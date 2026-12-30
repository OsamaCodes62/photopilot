"""Reconcile RevenueCat receipts on the server; the client never grants itself credits."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Protocol
from urllib.parse import quote

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    AdminTag,
    CreditLedger,
    Device,
    LedgerReason,
    OwnerKind,
    PurchaseGrant,
    User,
)
from app.ids import new_id
from app.services import credits
from app.services.credits import CreditOwner


class _Subscriber(Protocol):
    """`Device` and `User` carry the same two fields on purpose — see
    `db/models.User`'s docstring — so this reads either structurally instead
    of needing a `Device | User` branch at every call site."""

    subscribed: bool
    subscription_expires_at: datetime | None


def is_subscribed(entity: _Subscriber | None) -> bool:
    return bool(
        entity
        and entity.subscribed
        and (
            entity.subscription_expires_at is None
            or entity.subscription_expires_at > datetime.now(UTC)
        )
    )


async def subscriber_entity(session: AsyncSession, owner: CreditOwner) -> Device | User | None:
    """The row `is_subscribed` should read for this owner — a `User` once
    signed in, the `Device` until then."""
    if owner.user_id is not None:
        return await session.get(User, owner.user_id)
    return await session.get(Device, owner.device_id)


#: A subscription granted by an operator rather than bought: test accounts
#: (`services/test_accounts.py`) and store-review accounts. RevenueCat knows
#: nothing about it, so `sync_purchases` leaves Pro alone for an account with
#: this tag instead of lapsing it. Reserved: the admin API refuses to add it
#: (`services/admin.add_tag`), so only the `app.cli` commands can comp Pro.
COMP_PRO_TAG = "comp-pro"

#: An account whose store TEST purchases count in production as if they were
#: real: the owner's own phone, a QA tester. Production otherwise ignores every
#: purchase RevenueCat flags `is_sandbox`, because anyone listed as a Play
#: license tester, or any TestFlight user on iOS, can make one for free with a
#: test card. A sandbox purchase looks the same whoever made it, so the opt-in
#: is per account. Reserved like `comp-pro`: only `python -m app.cli
#: sandbox-tester` sets it.
SANDBOX_TESTER_TAG = "sandbox-tester"


def _subscription(subscriber: dict[str, Any], product_id: str) -> dict[str, Any] | None:
    """The subscriber's entry for `product_id`, keyed either by the bare id or,
    for a Google Play subscription, as `<subscriptionId>:<basePlanId>` — the
    form RevenueCat uses for Play's base plans (`photopilot_pro_monthly:monthly`)."""
    subscriptions: dict[str, dict[str, Any]] = subscriber.get("subscriptions", {})
    if product_id in subscriptions:
        return subscriptions[product_id]
    for key, purchase in subscriptions.items():
        if key.split(":", 1)[0] == product_id:
            return purchase
    return None


async def _has_tag(session: AsyncSession, user: User, label: str) -> bool:
    tag = await session.scalar(
        select(AdminTag.id).where(
            AdminTag.owner_kind == OwnerKind.USER,
            AdminTag.owner_id == user.id,
            AdminTag.label == label,
        )
    )
    return tag is not None


async def _has_comped_pro(session: AsyncSession, user: User) -> bool:
    return await _has_tag(session, user, COMP_PRO_TAG)


async def sync_purchases(
    session: AsyncSession, user_id: str, settings: Settings
) -> tuple[int, bool]:
    """Reconcile RevenueCat for a **signed-in** user.

    Accounts spec decisions #1/#3/#9: once a user exists, RevenueCat's
    `appUserID` is `user_id`, never `device_id` — the mobile client calls
    `Purchases.logIn(user_id)` before this ever runs (`commerce/purchases.ts`),
    and `routers/purchases.py`'s `UserDep` refuses to reach this function at
    all for an anonymous caller. There is no device-scoped purchase sync any
    more; a purchase made anonymously is unreachable by construction (the
    buy flow signs in first — decision #3), so nothing here needs to handle
    that case.
    """
    if settings.revenuecat_server_api_key is None:
        raise ValueError("RevenueCat is not configured")
    url = f"https://api.revenuecat.com/v1/subscribers/{quote(user_id, safe='')}"
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.get(
            url,
            headers={
                "Authorization": f"Bearer {settings.revenuecat_server_api_key.get_secret_value()}"
            },
        )
        response.raise_for_status()
    subscriber = response.json()["subscriber"]

    if session.bind is not None and session.bind.dialect.name != "sqlite":
        await session.execute(select(User.id).where(User.id == user_id).with_for_update())
    user = await session.get(User, user_id)
    if user is None:
        raise ValueError("unknown user")

    owner = CreditOwner(user_id=user_id)
    # Test purchases count everywhere but production, and in production only
    # for an account tagged `sandbox-tester`.
    count_sandbox = settings.env != "production" or await _has_tag(
        session, user, SANDBOX_TESTER_TAG
    )
    product_credits = {
        settings.revenuecat_credit_pack_5_id: settings.credit_pack_5_credits,
        settings.revenuecat_credit_pack_20_id: settings.credit_pack_20_credits,
    }
    for product_id, amount in product_credits.items():
        for purchase in subscriber.get("non_subscriptions", {}).get(product_id, []):
            if purchase.get("is_sandbox") and not count_sandbox:
                continue
            transaction_id = str(purchase.get("id", ""))
            if not transaction_id:
                continue
            # `is not None` rather than a bare truthiness test: in a boolean
            # context mypy resolves AsyncSession.get's overloads against `bool`
            # and rejects the entity argument.
            if await session.get(PurchaseGrant, transaction_id) is not None:
                continue
            session.add(
                PurchaseGrant(
                    id=transaction_id,
                    user_id=user_id,
                    product_id=product_id,
                    credits=amount,
                )
            )
            before = await credits.balance(session, owner)
            session.add(
                CreditLedger(
                    id=new_id(),
                    user_id=user_id,
                    delta=amount,
                    reason=LedgerReason.PURCHASE_GRANT,
                    external_ref=transaction_id,
                    balance_after=before + amount,
                )
            )
            await session.flush()

    # Tracked as (expiry, product_id) pairs rather than bare expiries so the
    # tier that is actually active — the one with the latest expiry — is
    # known below, not just *that* the user is subscribed to *something*.
    # plan/16-pricing-and-margin.md §5: each of the three products grants its
    # own credit amount, so which one matched has to survive this loop.
    tier_expiries: list[tuple[datetime, str]] = []
    for product_id in (
        settings.revenuecat_pro_weekly_id,
        settings.revenuecat_pro_monthly_id,
        settings.revenuecat_pro_quarterly_id,
        settings.revenuecat_pro_yearly_id,
    ):
        purchase = _subscription(subscriber, product_id)
        if not purchase or purchase.get("refunded_at"):
            continue
        if purchase.get("is_sandbox") and not count_sandbox:
            continue
        value = purchase.get("expires_date")
        if value:
            expiry = datetime.fromisoformat(value.replace("Z", "+00:00"))
            tier_expiries.append((expiry, product_id))
    active_product_id: str | None = None
    if tier_expiries:
        latest_expiry, active_product_id = max(tier_expiries, key=lambda pair: pair[0])
        user.subscription_expires_at = latest_expiry
    elif await _has_comped_pro(session, user):
        # Comped Pro has nothing in RevenueCat to find. Left as it is, rather
        # than lapsed, so Restore on a test or review account does not quietly
        # take Pro away. It still ends at its own expiry.
        active_product_id = user.subscription_product_id
    else:
        user.subscription_expires_at = datetime.now(UTC)
    user.subscribed = (
        user.subscription_expires_at is not None
        and user.subscription_expires_at > datetime.now(UTC)
    )
    # Persisted so a caller holding only this row — `GET /me`, which has no
    # RevenueCat snapshot — can resolve both the grant's amount and its
    # cadence. Cleared when nothing is active, so a lapsed subscriber does
    # not keep renewing on their old tier's boundary.
    user.subscription_product_id = active_product_id if user.subscribed else None
    await session.flush()

    # A user that just subscribed has not necessarily hit GET /me yet this
    # period — without this, a fresh Pro purchase could 402 on its very next
    # Generate because no grant has landed. plan/16-pricing-and-margin.md §5.1.
    # `active_product_id` is the product with the latest expiry above, so the
    # grant amount matches the tier the subscriber is actually on.
    if user.subscribed:
        await credits.ensure_period_grant(
            session,
            owner,
            settings,
            subscribed=True,
            subscription_product_id=active_product_id,
        )
        await session.flush()

    return await credits.balance(session, owner), user.subscribed
