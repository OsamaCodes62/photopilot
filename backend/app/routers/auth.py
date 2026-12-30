"""Device attestation.

plan/06-milestone-2-backend.md §7.2. These two endpoints are the only
unauthenticated surface in `/v1`, and they exist because an endpoint that
proxies a $0.10-per-call model with no auth is an open relay from the moment it
has a public DNS name — the app binary hands anyone the URL.

This authenticates a *device*, not a person. §7.4 is explicit that device-bound
credits are farmable by device reset and lost on reinstall, and that real
accounts are the gate for a public build rather than for a first TestFlight.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Request
from sqlalchemy import select

from app.db.models import AuthProvider, Device
from app.deps import DeviceDep, ServicesDep, SessionDep, client_ip
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.logging import get_logger
from app.schemas import (
    AppleSignInCreate,
    AttestCreate,
    ChallengeView,
    GoogleSignInCreate,
    SignInView,
    SupabaseSignInCreate,
    TokenView,
)
from app.security import attest
from app.security.tokens import issue, issue_user
from app.services import aliases, credits, identity

router = APIRouter(prefix="/v1/auth", tags=["auth"])


@router.get("/challenge", response_model=ChallengeView)
async def challenge(request: Request, session: SessionDep, container: ServicesDep) -> ChallengeView:
    # Rate-limited by IP: this endpoint is free to call and mints database rows,
    # so it is the obvious thing to hammer.
    container.ip_limiter.check(client_ip(request))

    row = await attest.new_challenge(session, container.settings)
    await session.commit()
    return ChallengeView(
        challenge_id=row.id,
        nonce=row.nonce,
        expires_in=container.settings.attest_challenge_ttl_s,
    )


@router.post("/attest", response_model=TokenView)
async def attest_device(
    request: Request,
    payload: AttestCreate,
    session: SessionDep,
    container: ServicesDep,
) -> TokenView:
    settings = container.settings
    container.ip_limiter.check(client_ip(request))

    row = await attest.consume_challenge(session, payload.challenge_id, settings)
    key_id = attest.verify_attestation(
        platform=payload.platform,
        attestation=payload.attestation,
        key_id=payload.key_id,
        nonce=row.nonce,
        settings=settings,
    )

    existing = await session.execute(
        select(Device).where(
            Device.platform == payload.platform, Device.attestation_key_id == key_id
        )
    )
    device = existing.scalar_one_or_none()
    first_grant = device is None
    if device is None:
        device = Device(
            id=new_id(),
            platform=payload.platform,
            attestation_key_id=key_id,
        )
        session.add(device)
        await session.flush()
        await aliases.ensure(session, "device", device.id)
    device.last_seen_at = datetime.now(UTC)
    if payload.device is not None:
        # Refreshed on every attestation: an OS update changes `os_version`.
        device.is_simulator = payload.device.is_simulator
        device.model = payload.device.model
        device.os_version = payload.device.os_version

    from app.services.purchases import is_subscribed

    # The free (or Pro) grant is idempotent per period, so re-attesting every
    # fifteen minutes does not mint credits. A device is never subscribed on
    # its own first-ever attestation (subscribing requires a prior device),
    # so `first_grant` and `is_subscribed(device)` are never both live at
    # once — but re-attestation of an existing, now-subscribed device is
    # exactly why this has to be checked here too, not only in `GET /me`.
    await credits.ensure_period_grant(
        session, device.id, settings, subscribed=is_subscribed(device), first_grant=first_grant
    )
    await session.commit()

    get_logger().info("auth.attested", device_id=device.id, platform=payload.platform)
    issued = issue(device.id, settings)
    return TokenView(
        token=issued.token,
        expires_in=issued.expires_in,
        device_id=issued.device_id,
    )


def _unauthorized() -> ApiError:  # pragma: no cover — kept for call sites to reuse
    return ApiError(ErrorCategory.UNAUTHORIZED)


async def _complete_sign_in(
    session: SessionDep,
    container: ServicesDep,
    *,
    provider: AuthProvider,
    subject: str,
    email: str | None,
    converting_device_id: str,
    display_name: str | None = None,
) -> SignInView:
    """Shared tail of both provider endpoints below: run the migration
    transaction, issue a user token embedding `converting_device_id` (so
    every device-scoped dependency keeps working under the new token — see
    `security/tokens.Principal`), and commit."""
    result = await identity.resolve_or_create_user_and_migrate(
        session,
        provider=provider,
        subject=subject,
        email=email,
        converting_device_id=converting_device_id,
        settings=container.settings,
        display_name=display_name,
    )
    await session.commit()

    get_logger().info(
        "auth.signed_in",
        provider=provider,
        user_id=result.user_id,
        device_id=converting_device_id,
        bonus_granted=result.bonus_granted,
        migrated_credits=result.migrated_credits,
    )
    issued = issue_user(result.user_id, converting_device_id, container.settings)
    return SignInView(
        token=issued.token,
        expires_in=issued.expires_in,
        user_id=issued.user_id,
        device_id=issued.device_id,
        credits=result.credits,
        subscribed=result.subscribed,
        bonus_granted=result.bonus_granted,
        migrated_credits=result.migrated_credits,
    )


@router.post("/apple", response_model=SignInView)
async def sign_in_with_apple(
    payload: AppleSignInCreate,
    device_id: DeviceDep,
    session: SessionDep,
    container: ServicesDep,
) -> SignInView:
    """Accounts spec decisions #3/#4: exchange a native Sign in with Apple
    `identityToken` for a PhotoPilot account and a user-scoped session token.

    Requires a valid device bearer token (`DeviceDep`) — the caller must
    already be an attested, anonymous device before it can sign in, which is
    always true in practice (the app attests on launch) and is what lets this
    endpoint know *which* device's balance to migrate. A successful Apple
    sign-in resolves or creates the account in one call. The shipping app no
    longer calls this: Apple, Google and email all go through Supabase and
    `POST /v1/auth/supabase` below.
    """
    subject = await identity.verify_apple_identity_token(payload.identity_token, container.settings)
    return await _complete_sign_in(
        session,
        container,
        provider=AuthProvider.APPLE,
        subject=subject,
        email=None,
        converting_device_id=device_id,
    )


@router.post("/google", response_model=SignInView)
async def sign_in_with_google(
    payload: GoogleSignInCreate,
    device_id: DeviceDep,
    session: SessionDep,
    container: ServicesDep,
) -> SignInView:
    """The Google counterpart of `sign_in_with_apple` — see its docstring."""
    subject = identity.verify_google_id_token(payload.id_token, container.settings)
    return await _complete_sign_in(
        session,
        container,
        provider=AuthProvider.GOOGLE,
        subject=subject,
        email=None,
        converting_device_id=device_id,
    )


@router.post("/supabase", response_model=SignInView)
async def sign_in_with_supabase(
    payload: SupabaseSignInCreate,
    device_id: DeviceDep,
    session: SessionDep,
    container: ServicesDep,
) -> SignInView:
    """Exchange a verified Supabase Auth session for a PhotoPilot session.

    Supabase owns email/password and linked Google/Apple identities; this API
    continues to own PhotoPilot credits, device migration and billing identity.
    """
    subject, email, metadata_name = await identity.verify_supabase_access_token(
        payload.access_token, container.settings
    )
    return await _complete_sign_in(
        session,
        container,
        provider=AuthProvider.SUPABASE,
        subject=subject,
        email=email,
        converting_device_id=device_id,
        # Supabase's own metadata first (the sign-up form's name, Google's);
        # the client's hint covers Apple, whose name never reaches Supabase.
        display_name=metadata_name or payload.display_name,
    )
