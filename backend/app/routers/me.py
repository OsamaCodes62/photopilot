"""The credit pill, the paywall gate, and account deletion.

plan/06-milestone-2-backend.md §6.2. The balance is read from the ledger rather
than from a column, so this endpoint cannot disagree with what the debit
actually did (04 §8.1).

`DELETE /v1/me` is specified by 07 §5.3 rather than by 06, because it is a
Milestone 3 obligation — but it is a *store-submission* obligation, not a
feature, so it lands with the API rather than waiting for the Profile screen
that will call it.
"""

from __future__ import annotations

from fastapi import APIRouter, Response, status

from app.db.models import User
from app.deps import OwnerDep, PrincipalDep, ServicesDep, SessionDep, StoreDep, UserDep
from app.schemas import AvatarSet, MeView, ProfileUpdate, ProfileView
from app.services import account, credits, profile

router = APIRouter(prefix="/v1", tags=["me"])


@router.get("/me", response_model=MeView)
async def me(
    principal: PrincipalDep,
    owner: OwnerDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> MeView:
    from app.services.purchases import is_subscribed, subscriber_entity

    entity = await subscriber_entity(session, owner)
    subscribed = is_subscribed(entity)

    # The monthly grant lands the first time a new period is observed, so an
    # owner that has not generated all month still sees its credits refresh.
    # `subscribed` is known before this call now, because a subscriber's Pro
    # grant and a free tier's monthly grant are different amounts under the
    # same period key (plan/16 §5.1) — the caller has to pick one.
    # The product the owner is actually on (persisted by `sync_purchases`), so
    # the grant is both the right AMOUNT and on the right BOUNDARY. Without it
    # every tier renewed on a monthly key and a yearly subscriber collected
    # their whole yearly allowance twelve times a year.
    product_id = getattr(entity, "subscription_product_id", None)
    await credits.ensure_period_grant(
        session,
        owner,
        container.settings,
        subscribed=subscribed,
        subscription_product_id=product_id,
    )
    await session.commit()

    signed_in = principal.kind == "user"
    user_profile = None
    if signed_in and isinstance(entity, User):
        user_profile = await profile.view(store, entity)

    return MeView(
        device_id=principal.device_id,
        user_id=principal.id if signed_in else None,
        credits=await credits.balance(session, owner),
        subscribed=subscribed,
        plan="subscribed" if subscribed else "free",
        resets_at=(
            credits.period_end(
                credits.current_period(
                    cadence=container.settings.grant_cadence_for_product(product_id)
                    if subscribed
                    else "monthly"
                )
            )
            if subscribed or container.settings.free_credits_per_month > 0
            else None
        ),
        renews_at=None,
        profile=user_profile,
    )


@router.delete("/me", status_code=status.HTTP_204_NO_CONTENT)
async def delete_me(
    principal: PrincipalDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> Response:
    """Erase the caller's account: every stored object, every row, and the
    device itself — and, when signed in, the account, every device it has
    signed in on, and its Supabase login (`account.delete_user_account`).
    Irreversible, with no grace period and no support path to restore
    (07 §5.3).

    **Two things the client must know**, because neither is guessable from the
    status code:

    * The confirmation flow is the client's job, and 07 §5.3 specifies it in
      detail — a full-screen confirmation, the word `DELETE` typed rather than
      a checkbox, and, if subscribed, an unmissable warning that deleting the
      account does **not** cancel a store subscription. This endpoint deletes
      on the first call; it has no idea whether anyone was asked.
    * A retry after success returns **401**, not 204. The bearer token still
      verifies cryptographically for the rest of its ~15 minutes, but the
      device it names is gone, so `current_device_id` rejects it. Treat a 401
      here as "already deleted" and continue with the local wipe — the
      alternative, making this route the one endpoint that accepts a token for
      a nonexistent device, would be a worse trade than a special case in one
      client method.

    Deliberately not a soft delete. A `deleted_at` column would leave the
    photographs in the bucket and the rows in the table, which is the opposite
    of what the user asked for and of what an erasure request obliges.
    """
    if principal.kind == "user":
        await account.delete_user_account(
            session, store, container.settings, principal.id, principal.device_id
        )
    else:
        await account.delete_account(session, store, principal.device_id)
    await session.commit()
    # 204 explicitly rather than by returning None: FastAPI would otherwise
    # serialise `null` into a body, and a 204 with a body is malformed.
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ------------------------------------------------------------------ profile
#
# Design/design_handoff_profile. Signed-in only (`UserDep` is a 401 for an
# anonymous device): the guest Profile has no name or photo to edit, and a
# photo stored against a device would be lost the moment it signed in.


@router.patch("/me/profile", response_model=ProfileView)
async def update_profile(
    payload: ProfileUpdate, user_id: UserDep, session: SessionDep, store: StoreDep
) -> ProfileView:
    user = await profile.load_user(session, user_id)
    user.display_name = profile.clean_name(payload.name)
    await session.commit()
    return await profile.view(store, user)


@router.put("/me/avatar", response_model=ProfileView)
async def set_avatar(
    payload: AvatarSet,
    user_id: UserDep,
    principal: PrincipalDep,
    session: SessionDep,
    store: StoreDep,
) -> ProfileView:
    """Take a committed upload (`POST /v1/assets` + commit, from this device)
    as the profile photo. The client has already cropped it; the server
    squares and shrinks it and keeps its own copy."""
    user = await profile.load_user(session, user_id)
    await profile.set_avatar(
        session, store, user, asset_id=payload.asset_id, device_id=principal.device_id
    )
    await session.commit()
    return await profile.view(store, user)


@router.delete("/me/avatar", response_model=ProfileView)
async def remove_avatar(user_id: UserDep, session: SessionDep, store: StoreDep) -> ProfileView:
    user = await profile.load_user(session, user_id)
    await profile.remove_avatar(store, user)
    await session.commit()
    return await profile.view(store, user)
