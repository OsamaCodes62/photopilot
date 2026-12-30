"""Ready-made accounts for testers — `python -m app.cli make-test-account`.

Testing needs two kinds of signed-in account on demand: a free one and a Pro
one. Signing up through the app works for the first, but Pro normally comes
only from a store purchase synced through RevenueCat, which a tester on a
directly installed build cannot make. This creates either kind in one step:
the Supabase login, the PhotoPilot account behind it, and — for Pro — an
active subscription set directly on the account.

**Test accounts never in production or staging** — `create_test_account`
refuses to run anywhere but local, ci and testing. The one production case,
a store-review account, goes through `comp_pro_account` instead
(`python -m app.cli comp-pro`), which comps Pro on an account that already
has a login and demands an explicit production confirmation.

Comped Pro is the `comp-pro` tag plus an ordinary subscription expiry on the
account (`services/purchases.COMP_PRO_TAG`): purchase sync leaves it alone,
and it ends at its expiry like a bought one.

Two ways in:

* **Password** (default): the login is created confirmed, with a password the
  command prints once. Works today, with no email sender.
* **Emailed link** (`--email-link`): Supabase emails an invite link that
  opens the app signed in (`photopilot://auth/callback`, completed by
  mobile's `finishSupabaseCallback`). Needs a working email sender on the
  Supabase project — its built-in mailer only delivers to the project's own
  team members.
"""

from __future__ import annotations

import contextlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import AdminAuditEvent, AdminTag, AuthProvider, OwnerKind, User
from app.ids import new_id
from app.services import admin, identity
from app.services.purchases import COMP_PRO_TAG, SANDBOX_TESTER_TAG

#: On every account this creates, so the operations dashboard shows at a
#: glance which accounts are not real customers.
TESTER_TAG = "tester"
#: How long a comped subscription runs by default. Long enough not to lapse
#: mid-test or mid-review.
COMP_PRO_DAYS = 365
#: Where the emailed link lands. Must be in the Supabase project's Redirect
#: URLs (mobile/docs/AUTH.md).
INVITE_REDIRECT = "photopilot://auth/callback"

_ACTOR = "cli:make-test-account"
_ALLOWED_ENVS = ("local", "ci", "testing")


class TestAccountError(Exception):
    """Refused, with a message fit to print."""


@dataclass(frozen=True, slots=True)
class TestAccount:
    user_id: str
    email: str
    pro: bool
    #: Set when the account was created with a password; None when a link was
    #: emailed instead.
    password: str | None


async def create_test_account(
    session: AsyncSession,
    settings: Settings,
    *,
    email: str,
    pro: bool,
    email_link: bool,
    password: str | None = None,
) -> TestAccount:
    """Create the Supabase login and the PhotoPilot account behind it.

    The Supabase user comes first: the PhotoPilot account is keyed by its id.
    Leaves the transaction open for the caller to commit.
    """
    if settings.env not in _ALLOWED_ENVS:
        raise TestAccountError(
            f"refusing to create a test account in {settings.env!r}; "
            f"only {', '.join(_ALLOWED_ENVS)} are allowed"
        )
    if not settings.supabase_url or settings.supabase_secret_key is None:
        raise TestAccountError(
            "PHOTOPILOT_SUPABASE_URL and PHOTOPILOT_SUPABASE_SECRET_KEY must be set"
        )
    email = email.strip().lower()

    if email_link:
        password = None
        subject = await _supabase_invite(email, settings)
    else:
        password = password or _policy_password()
        subject = await _supabase_create_user(email, password, settings)

    result = await identity.resolve_or_create_user_and_migrate(
        session,
        provider=AuthProvider.SUPABASE,
        subject=subject,
        email=email,
        converting_device_id=None,
        settings=settings,
    )
    owner = admin.OwnerRef(OwnerKind.USER, result.user_id)
    await admin.add_tag(
        session, owner, label=TESTER_TAG, note="created by make-test-account", actor=_ACTOR
    )
    if pro:
        user = await session.get(User, result.user_id)
        assert user is not None  # just resolved or created above
        await comp_pro(
            session, settings, user, days=COMP_PRO_DAYS, reason="test account", actor=_ACTOR
        )
    await session.flush()
    return TestAccount(user_id=result.user_id, email=email, pro=pro, password=password)


async def comp_pro(
    session: AsyncSession,
    settings: Settings,
    user: User,
    *,
    days: int,
    reason: str,
    actor: str,
) -> datetime:
    """Give `user` an active Pro subscription for `days`, without a purchase.
    Returns when it ends. Idempotent: running it again extends the expiry."""
    expires = datetime.now(UTC) + timedelta(days=days)
    user.subscribed = True
    user.subscription_expires_at = expires
    user.subscription_product_id = settings.revenuecat_pro_monthly_id

    # Written directly rather than through `admin.add_tag`, which refuses this
    # label so the dashboard cannot hand out free subscriptions.
    existing = await session.scalar(
        select(AdminTag).where(
            AdminTag.owner_kind == OwnerKind.USER,
            AdminTag.owner_id == user.id,
            AdminTag.label == COMP_PRO_TAG,
        )
    )
    note = f"{reason}; comped Pro until {expires:%Y-%m-%d}"
    if existing is None:
        session.add(
            AdminTag(
                id=new_id(),
                owner_kind=OwnerKind.USER,
                owner_id=user.id,
                label=COMP_PRO_TAG,
                note=note,
                created_by=actor,
            )
        )
    else:
        existing.note = note
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor=actor,
            action="comp_pro",
            owner_kind=OwnerKind.USER,
            owner_id=user.id,
            detail=note[:280],
        )
    )
    await session.flush()
    return expires


async def comp_pro_account(
    session: AsyncSession,
    settings: Settings,
    *,
    supabase_user_id: str,
    email: str | None,
    days: int,
    reason: str,
    confirm_production: bool,
) -> tuple[str, datetime]:
    """Comp Pro on an account that already has a Supabase login — a store
    reviewer's. Creates the PhotoPilot account behind the login if the
    person has never signed in to the app, so Pro is there the first time
    they do. Returns the PhotoPilot user id and the expiry."""
    if settings.env in ("staging", "production") and not confirm_production:
        raise TestAccountError(
            f"this would give free Pro to an account in {settings.env!r}; "
            "re-run with --confirm-production if that is intended"
        )
    result = await identity.resolve_or_create_user_and_migrate(
        session,
        provider=AuthProvider.SUPABASE,
        subject=supabase_user_id,
        email=email.strip().lower() if email else None,
        converting_device_id=None,
        settings=settings,
    )
    user = await session.get(User, result.user_id)
    assert user is not None  # just resolved or created above
    expires = await comp_pro(
        session, settings, user, days=days, reason=reason, actor="cli:comp-pro"
    )
    return result.user_id, expires


async def make_sandbox_tester(
    session: AsyncSession,
    settings: Settings,
    *,
    user_id: str,
    reason: str,
    confirm_production: bool,
) -> None:
    """Let `user_id`'s store TEST purchases count in this environment as if
    they were real (`services/purchases.SANDBOX_TESTER_TAG`), so a tester on a
    production build sees what a paying customer sees: Pro, the plan's
    credits, a switch changing them. Idempotent."""
    if settings.env in ("staging", "production") and not confirm_production:
        raise TestAccountError(
            f"test-card purchases would grant real Pro and credits in {settings.env!r}; "
            "re-run with --confirm-production if that is intended"
        )
    user = await session.get(User, user_id)
    if user is None:
        raise TestAccountError(f"no PhotoPilot user {user_id!r}; sign in to the app first")
    existing = await session.scalar(
        select(AdminTag).where(
            AdminTag.owner_kind == OwnerKind.USER,
            AdminTag.owner_id == user.id,
            AdminTag.label == SANDBOX_TESTER_TAG,
        )
    )
    if existing is None:
        session.add(
            AdminTag(
                id=new_id(),
                owner_kind=OwnerKind.USER,
                owner_id=user.id,
                label=SANDBOX_TESTER_TAG,
                note=reason,
                created_by="cli:sandbox-tester",
            )
        )
    else:
        existing.note = reason
    session.add(
        AdminAuditEvent(
            id=new_id(),
            actor="cli:sandbox-tester",
            action="sandbox_tester",
            owner_kind=OwnerKind.USER,
            owner_id=user.id,
            detail=reason[:280],
        )
    )
    await session.flush()


def _policy_password() -> str:
    """16 random characters that satisfy both projects' password policy (8+,
    with a letter and a digit) — `token_urlsafe` alone sometimes has no digit."""
    while True:
        candidate = secrets.token_urlsafe(12)
        if any(c.isdigit() for c in candidate) and any(c.isalpha() for c in candidate):
            return candidate


async def _supabase_create_user(email: str, password: str, settings: Settings) -> str:
    return await _supabase_admin(
        "POST",
        "/auth/v1/admin/users",
        settings,
        json={"email": email, "password": password, "email_confirm": True},
    )


async def _supabase_invite(email: str, settings: Settings) -> str:
    return await _supabase_admin(
        "POST",
        "/auth/v1/invite",
        settings,
        json={"email": email},
        params={"redirect_to": INVITE_REDIRECT},
    )


async def _supabase_admin(
    method: str,
    path: str,
    settings: Settings,
    *,
    json: dict[str, Any],
    params: dict[str, str] | None = None,
) -> str:
    """One Supabase admin call that creates a user; returns the user's id."""
    assert settings.supabase_url is not None and settings.supabase_secret_key is not None
    key = settings.supabase_secret_key.get_secret_value()
    if not key.isascii():
        # The Supabase CLI prints secret keys masked (`sb_secret_abc••••`)
        # unless run with --reveal; a copied mask cannot be sent as a header.
        raise TestAccountError(
            "PHOTOPILOT_SUPABASE_SECRET_KEY looks masked; copy the full key "
            "(Supabase CLI: `projects api-keys --reveal`)"
        )
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.request(
                method,
                f"{settings.supabase_url.rstrip('/')}{path}",
                headers={"apikey": key, "Authorization": f"Bearer {key}"},
                json=json,
                params=params,
            )
    except httpx.HTTPError as exc:
        raise TestAccountError(f"Supabase is unreachable: {type(exc).__name__}") from exc

    if response.status_code in (200, 201):
        user_id = response.json().get("id")
        if isinstance(user_id, str) and user_id:
            return user_id
        raise TestAccountError("Supabase created the user but returned no id")

    body: dict[str, Any] = {}
    with contextlib.suppress(ValueError):
        body = response.json()
    code = body.get("error_code") or body.get("code")
    message = body.get("msg") or body.get("message") or response.text
    if code == "email_exists" or (response.status_code == 422 and "already" in str(message)):
        raise TestAccountError(
            f"{json['email']} already has a Supabase login in this project; "
            "delete it in the Supabase dashboard (Authentication → Users) or use another address"
        )
    if path == "/auth/v1/invite":
        raise TestAccountError(
            f"Supabase could not send the invite ({response.status_code}: {message}). "
            "Its built-in mailer only reaches the project's team members — configure an "
            "email sender, or drop --email-link to use a password"
        )
    raise TestAccountError(f"Supabase refused ({response.status_code}): {message}")
