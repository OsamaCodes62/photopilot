"""Sign in with Apple / Google, and the anonymous-device -> account migration.

Accounts spec (extensive product/architecture discussion, decisions #1-#10).
Two independent things live here on purpose:

* **Verifying a federated identity token** (`verify_apple_identity_token`,
  `verify_google_id_token`) — proving the client really did complete an
  Apple/Google sign-in, and extracting the one thing this service trusts out
  of it: the provider's stable subject id (`sub`). Nothing else in either
  token is trusted; in particular an email is recorded if present but is
  never used as a join key (see `db.models.User`'s docstring on the
  cross-provider residual risk this deliberately leaves unresolved).

* **The migration transaction** (`resolve_or_create_user_and_migrate`) — the
  one-time move of an anonymous device's unspent balance onto the account
  that device just signed in to, plus the one-time +20 signup bonus. Both are
  gated on `created` (whether THIS call is the one that inserted the `User`
  row), which is what makes decision #5's hardest requirement hold by
  construction rather than by a separate check: a returning user signing in
  again — from the same device or a different one — always finds
  `created=False` and always skips both, so a second anonymous installation
  can never be summed into an already-initialized account.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, cast

import httpx
import jwt
from sqlalchemy import CursorResult, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.base import utcnow
from app.db.models import AccountDevice, AuthProvider, CreditLedger, LedgerReason, User
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.services import aliases, credits
from app.services.credits import CreditOwner
from app.services.profile import clean_name

APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys"
APPLE_ISSUER = "https://appleid.apple.com"
GOOGLE_ISSUERS = ("https://accounts.google.com", "accounts.google.com")

_apple_keys: dict[str, dict[str, Any]] = {}
_apple_keys_fetched_at: float = 0.0
_APPLE_KEYS_TTL_S = 3600.0


def _unauthorized(reason: str) -> ApiError:
    return ApiError(ErrorCategory.UNAUTHORIZED, detail=f"sign-in rejected: {reason}")


# --------------------------------------------------------- Apple identity token


async def _fetch_apple_keys(force: bool = False) -> dict[str, dict[str, Any]]:
    global _apple_keys, _apple_keys_fetched_at
    now = time.monotonic()
    if force or not _apple_keys or now - _apple_keys_fetched_at > _APPLE_KEYS_TTL_S:
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(APPLE_KEYS_URL)
            response.raise_for_status()
        _apple_keys = {str(key["kid"]): key for key in response.json()["keys"]}
        _apple_keys_fetched_at = now
    return _apple_keys


async def verify_apple_identity_token(identity_token: str, settings: Settings) -> str:
    """Verify a native Sign in with Apple `identityToken` and return its
    `sub` — a per-(team, app) stable identifier for the Apple account.

    Apple's own published verification steps: fetch the current JWK set,
    pick the key named by the token's `kid`, verify the RS256 signature, and
    check `iss`/`aud`/`exp`. `aud` must equal the app's bundle id, which is
    what `expo-apple-authentication`'s native flow issues the token to (the
    web/"Services ID" flow would issue a different `aud` — not used here).
    """
    client_id = settings.apple_signin_client_id or settings.attest_ios_bundle_id
    if not client_id:
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail=(
                "PHOTOPILOT_APPLE_SIGNIN_CLIENT_ID (or PHOTOPILOT_ATTEST_IOS_BUNDLE_ID) "
                "is unset — see app/services/identity.py"
            ),
        )
    try:
        header = jwt.get_unverified_header(identity_token)
    except jwt.InvalidTokenError as exc:
        raise _unauthorized("apple identity token is malformed") from exc
    kid = header.get("kid")
    if not isinstance(kid, str):
        raise _unauthorized("apple identity token names no key id")

    keys = await _fetch_apple_keys()
    jwk = keys.get(kid)
    if jwk is None:
        # Apple rotates keys; retry once against a forced-fresh fetch before
        # giving up, rather than caching a rejection for the next hour.
        keys = await _fetch_apple_keys(force=True)
        jwk = keys.get(kid)
    if jwk is None:
        raise _unauthorized("apple identity token key is unknown")

    try:
        public_key = jwt.PyJWK.from_dict(jwk).key
        claims = jwt.decode(
            identity_token,
            public_key,
            algorithms=["RS256"],
            audience=client_id,
            issuer=APPLE_ISSUER,
            options={"require": ["exp", "iat", "sub", "aud", "iss"]},
        )
    except jwt.InvalidTokenError as exc:
        raise _unauthorized(f"apple identity token rejected: {type(exc).__name__}") from exc

    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub:
        raise _unauthorized("apple identity token has no subject")
    return sub


# -------------------------------------------------------- Google id token


def verify_google_id_token(raw_id_token: str, settings: Settings) -> str:
    """Verify a Google Sign-In `idToken` and return its `sub` — the stable,
    per-Google-account identifier.

    Delegates to `google-auth`'s `id_token.verify_oauth2_token`, which fetches
    and caches Google's own JWK set and checks signature, `exp` and `iss` —
    only the audience check is this service's own responsibility, against
    the OAuth client id `@react-native-google-signin/google-signin` was
    configured with on the mobile side (its *Web* client id, per Google's own
    "get the ID token" instructions for that library).
    """
    if not settings.google_oauth_client_id:
        raise ApiError(ErrorCategory.INTERNAL, detail="PHOTOPILOT_GOOGLE_OAUTH_CLIENT_ID is unset")
    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token as google_id_token
    except ImportError as exc:  # pragma: no cover — dependency wiring only
        raise ApiError(ErrorCategory.INTERNAL, detail="google-auth is not installed") from exc

    try:
        # google-auth ships no inline type annotations, so this call is
        # "untyped" to mypy even though `ignore_missing_imports` resolves the
        # import itself; the shape of `claims` is documented, not inferred.
        claims = google_id_token.verify_oauth2_token(  # type: ignore[no-untyped-call]
            raw_id_token, google_requests.Request(), settings.google_oauth_client_id
        )
    except ValueError as exc:
        raise _unauthorized(f"google id token rejected: {exc}") from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise _unauthorized("google id token has an unexpected issuer")
    sub = claims.get("sub")
    if not isinstance(sub, str) or not sub:
        raise _unauthorized("google id token has no subject")
    return sub


async def verify_supabase_access_token(
    access_token: str, settings: Settings
) -> tuple[str, str | None, str | None]:
    """Validate a Supabase Auth session and return its stable user id, its
    email, and the name its metadata carries (if any).

    The name is `user_metadata.full_name` — what the app's own sign-up form
    writes (mobile `signUpWithEmail`), and what Supabase fills in from a
    Google identity — falling back to `name`. It only ever seeds an account
    that has no name yet (`resolve_or_create_user_and_migrate`).

    Asking Supabase's `/user` endpoint to validate the access token keeps the
    Auth project's JWT-key rotation and issuer rules in one authority. The
    publishable key only identifies the public client; it cannot administer
    the project or bypass row-level security.
    """
    if not settings.supabase_url or not settings.supabase_publishable_key:
        raise ApiError(ErrorCategory.INTERNAL, detail="Supabase Auth is not configured")
    try:
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(
                f"{settings.supabase_url.rstrip('/')}/auth/v1/user",
                headers={
                    "apikey": settings.supabase_publishable_key,
                    "Authorization": f"Bearer {access_token}",
                },
            )
    except httpx.HTTPError as exc:
        raise ApiError(
            ErrorCategory.PROVIDER_UNAVAILABLE, detail="Supabase Auth is unavailable"
        ) from exc
    if response.status_code != 200:
        raise _unauthorized("Supabase access token rejected")
    data = response.json()
    subject = data.get("id")
    email = data.get("email")
    if not isinstance(subject, str) or not subject:
        raise _unauthorized("Supabase user has no id")
    metadata = data.get("user_metadata")
    name = None
    if isinstance(metadata, dict):
        for field in ("full_name", "name"):
            value = metadata.get(field)
            if isinstance(value, str) and value.strip():
                name = value
                break
    return subject, email if isinstance(email, str) else None, name


async def delete_supabase_user(subject: str, settings: Settings) -> None:
    """Delete the Supabase Auth user behind a PhotoPilot account.

    Idempotent: a 404 means it is already gone, which is what a retried
    account deletion finds. Raises rather than returning quietly on anything
    else, because the caller must not erase the account's rows while its
    login survives — that login would sign straight back in to a brand-new
    account with a fresh signup bonus.
    """
    if not settings.supabase_url or settings.supabase_secret_key is None:
        if settings.env in ("local", "ci"):
            return
        raise ApiError(ErrorCategory.INTERNAL, detail="Supabase account deletion is not configured")
    key = settings.supabase_secret_key.get_secret_value()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.delete(
                f"{settings.supabase_url.rstrip('/')}/auth/v1/admin/users/{subject}",
                headers={"apikey": key, "Authorization": f"Bearer {key}"},
            )
    except httpx.HTTPError as exc:
        raise ApiError(
            ErrorCategory.PROVIDER_UNAVAILABLE, detail="Supabase Auth is unavailable"
        ) from exc
    if response.status_code in (200, 204, 404):
        return
    raise ApiError(
        ErrorCategory.INTERNAL,
        detail=f"Supabase refused to delete the auth user ({response.status_code})",
    )


# ------------------------------------------------------------- migration


@dataclass(frozen=True, slots=True)
class SignInResult:
    user_id: str
    credits: int
    subscribed: bool
    bonus_granted: bool
    migrated_credits: int


async def _resolve_or_create_user(
    session: AsyncSession, provider: str, subject: str, email: str | None
) -> tuple[User, bool]:
    """Find the user for `(provider, subject)`, or create it.

    Race-safe the same way `create_edit`'s idempotency-key insert is: try the
    insert, and on the unique constraint losing a race, roll back just that
    savepoint and re-select the row the winner created. Either way the
    caller gets a real row and an honest `created` flag.
    """
    existing = await session.execute(
        select(User).where(User.provider == provider, User.provider_subject == subject)
    )
    user = existing.scalar_one_or_none()
    if user is not None:
        return user, False

    user = User(id=new_id(), provider=provider, provider_subject=subject, email=email)
    session.add(user)
    savepoint = await session.begin_nested()
    try:
        await session.flush()
        await savepoint.commit()
        return user, True
    except IntegrityError:
        await savepoint.rollback()
        again = await session.execute(
            select(User).where(User.provider == provider, User.provider_subject == subject)
        )
        return again.scalar_one(), False


async def _link_device(session: AsyncSession, user_id: str, device_id: str) -> None:
    """Record (or refresh) that this account signed in on this device."""
    link = await session.get(AccountDevice, (user_id, device_id))
    if link is not None:
        link.last_signed_in_at = datetime.now(UTC)
        return
    savepoint = await session.begin_nested()
    try:
        session.add(AccountDevice(user_id=user_id, device_id=device_id))
        await session.flush()
        await savepoint.commit()
    except IntegrityError:
        await savepoint.rollback()  # a concurrent sign-in recorded it first


async def resolve_or_create_user_and_migrate(
    session: AsyncSession,
    *,
    provider: AuthProvider | str,
    subject: str,
    email: str | None,
    converting_device_id: str | None,
    settings: Settings,
    display_name: str | None = None,
) -> SignInResult:
    """Decision #5's whole transaction, atomically: resolve-or-create the
    user, migrate the converting device's current balance (first sign-in
    for this account only), and grant the one-time +20 bonus (first sign-in
    for this account, period — independent of which device).

    The caller commits; every write here is staged on `session` and nothing
    is visible to another transaction until that commit happens, which is
    what makes this "atomic" in the sense decision #5 asks for — not a
    single `UPDATE`, but one all-or-nothing unit of work.
    """
    user, created = await _resolve_or_create_user(session, str(provider), subject, email)

    # Lock the row for the rest of this transaction. Postgres only — SQLite's
    # writer is already serialised, and `SELECT ... FOR UPDATE` there is a
    # no-op that some SQLite builds reject outright.
    if session.bind is not None and session.bind.dialect.name != "sqlite":
        await session.execute(select(User.id).where(User.id == user.id).with_for_update())

    if converting_device_id is not None:
        await _link_device(session, user.id, converting_device_id)
        if created:
            # The person keeps the name operators already know them by.
            await aliases.transfer(
                session,
                from_kind="device",
                from_id=converting_device_id,
                to_kind="user",
                to_id=user.id,
            )
    await aliases.ensure(session, "user", user.id)

    migrated_credits = 0
    if created and converting_device_id is not None:
        # Decision #5(b)/(d), and the explicit guard in the paragraph after:
        # this branch only runs on the transaction that just INSERTed the
        # `User` row. A returning user — same device or a different one —
        # always finds `created=False` above and never reaches here, so a
        # second (or third...) anonymous installation signing into an
        # already-initialized account is never summed into its balance.
        device_owner = CreditOwner(device_id=converting_device_id)
        migrated_credits = await credits.balance(session, device_owner)
        if migrated_credits:
            user_owner = CreditOwner(user_id=user.id)
            before = await credits.balance(session, user_owner)
            session.add(
                CreditLedger(
                    id=new_id(),
                    user_id=user.id,
                    delta=migrated_credits,
                    reason=LedgerReason.DEVICE_MIGRATION,
                    external_ref=converting_device_id,
                    balance_after=before + migrated_credits,
                )
            )
            # Zero the device's own balance — an equal, opposite entry rather
            # than deleting or rewriting history, so the ledger stays
            # append-only (04 §8.1) and the anonymous identity cannot still
            # spend these credits after they have moved (decision #5(d): no
            # double-availability of the same credits).
            session.add(
                CreditLedger(
                    id=new_id(),
                    device_id=converting_device_id,
                    delta=-migrated_credits,
                    reason=LedgerReason.DEVICE_MIGRATION,
                    external_ref=user.id,
                    balance_after=0,
                )
            )
            await session.flush()

    bonus_granted = False
    if not user.signup_bonus_claimed:
        # Decision #5(c): claimed with a conditional UPDATE, not a read then
        # a write — two concurrent sign-ins for the same identity (a
        # double-tapped button firing two requests) race for this single
        # `UPDATE ... WHERE signup_bonus_claimed = false`, and only one of
        # them can ever see `rowcount == 1`.
        claim = cast(
            "CursorResult[Any]",
            await session.execute(
                update(User)
                .where(User.id == user.id, User.signup_bonus_claimed.is_(False))
                .values(signup_bonus_claimed=True)
                .execution_options(synchronize_session=False)
            ),
        )
        if claim.rowcount == 1:
            user.signup_bonus_claimed = True
            user_owner = CreditOwner(user_id=user.id)
            before = await credits.balance(session, user_owner)
            session.add(
                CreditLedger(
                    id=new_id(),
                    user_id=user.id,
                    delta=settings.signin_bonus_credits,
                    reason=LedgerReason.SIGNUP_BONUS,
                    external_ref=user.id,
                    balance_after=before + settings.signin_bonus_credits,
                )
            )
            bonus_granted = True

    # A name only ever fills a gap: someone who renamed themselves on the
    # Account screen keeps that name through every later sign-in. The email
    # likewise fills in for an account created before it was recorded.
    if user.display_name is None:
        user.display_name = clean_name(display_name)
    if user.email is None and email:
        user.email = email

    user.last_seen_at = utcnow()
    await session.flush()

    from app.services.purchases import is_subscribed

    owner = CreditOwner(user_id=user.id)
    return SignInResult(
        user_id=user.id,
        credits=await credits.balance(session, owner),
        subscribed=is_subscribed(user),
        bonus_granted=bonus_granted,
        migrated_credits=migrated_credits,
    )
