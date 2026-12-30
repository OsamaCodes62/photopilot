"""Dependency injection, and the one place the long-lived objects are built.

The engine, the provider's HTTP client and the boto3 client all hold sockets or
threads, so they are created once at startup and hung off `app.state` rather
than constructed per request. FastAPI's `Depends` then hands them out.

A note on the object store: local development gets a filesystem store because
this host has no Docker and therefore no MinIO (§1.1). That store is a
convenience, not a security boundary, and `build_object_store` refuses it
outside local/ci.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated, cast

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.base import create_engine, create_session_factory
from app.db.models import Device, User
from app.errors import ApiError, ErrorCategory
from app.observability import OperationalEventSink, build_event_sink
from app.providers.base import ImageEditorProvider
from app.providers.model_router import fallback_route_key
from app.providers.registry import get_available_providers
from app.security import tokens
from app.security.limits import TokenBucketLimiter, device_limiter, ip_limiter
from app.services.credits import CreditOwner
from app.storage.base import ObjectStore


@dataclass(slots=True)
class Services:
    """Everything with a lifetime longer than one request."""

    settings: Settings
    engine: AsyncEngine
    session_factory: async_sessionmaker[AsyncSession]
    store: ObjectStore
    provider: ImageEditorProvider
    #: ADR-004. Every route `model_router.choose` may pick between, keyed by
    #: `catalog.ModelProfile.route_key`. Always contains at least the same
    #: route `provider` above resolves to — see
    #: `registry.get_available_providers`.
    providers: dict[str, ImageEditorProvider]
    device_limiter: TokenBucketLimiter
    ip_limiter: TokenBucketLimiter
    event_sink: OperationalEventSink


def build_object_store(settings: Settings) -> ObjectStore:
    if settings.env in ("local", "ci") and settings.s3_endpoint_url is None:
        from app.storage.local import LocalObjectStore

        return LocalObjectStore(base_dir=settings.local_storage_dir, settings=settings)

    from app.storage.s3 import S3ObjectStore

    return S3ObjectStore(settings=settings)


def build_services(settings: Settings) -> Services:
    engine = create_engine(settings.database_url)
    # One construction, not two: `providers` already contains the exact
    # object `get_provider(settings)` would build for `fallback_route_key` —
    # see `registry.get_available_providers` — so `provider` below is a
    # lookup into it rather than a second, duplicate adapter (and a second
    # httpx.AsyncClient) for the same route.
    providers = get_available_providers(settings)
    return Services(
        settings=settings,
        engine=engine,
        session_factory=create_session_factory(engine),
        store=build_object_store(settings),
        provider=providers[fallback_route_key(settings)],
        providers=providers,
        device_limiter=device_limiter(settings),
        ip_limiter=ip_limiter(settings),
        event_sink=build_event_sink(settings),
    )


def services(request: Request) -> Services:
    container = getattr(request.app.state, "services", None)
    if container is None:  # pragma: no cover — only reachable if startup failed
        raise RuntimeError("application services were never built")
    assert isinstance(container, Services)
    return container


ServicesDep = Annotated[Services, Depends(services)]


def settings_dep(container: ServicesDep) -> Settings:
    return container.settings


SettingsDep = Annotated[Settings, Depends(settings_dep)]


async def db_session(container: ServicesDep) -> AsyncIterator[AsyncSession]:
    async with container.session_factory() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


SessionDep = Annotated[AsyncSession, Depends(db_session)]


def object_store(container: ServicesDep) -> ObjectStore:
    return container.store


StoreDep = Annotated[ObjectStore, Depends(object_store)]


def provider(container: ServicesDep) -> ImageEditorProvider:
    return container.provider


ProviderDep = Annotated[ImageEditorProvider, Depends(provider)]


def client_ip(request: Request) -> str:
    """The best available caller identity for the per-IP bucket.

    `X-Forwarded-For` is trusted only because every deployed environment sits
    behind a proxy that sets it; a direct-to-uvicorn deployment would let a
    caller forge it, which is one more reason §7.4 lists an edge WAF as a
    blocker for a public build.
    """
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


async def _resolve_principal(request: Request, container: ServicesDep) -> tokens.Principal:
    """Decode the bearer token into a `Principal` exactly once per request.

    Both `current_device_id` and `current_principal` call this; the result is
    cached on `request.state` so a handler that depends on both (an
    owner-aware credit operation still needs `device_id` for a project FK)
    pays for one JWT decode and one or two primary-key lookups, not two of
    each.
    """
    cached = getattr(request.state, "principal", None)
    if cached is not None:
        return cast("tokens.Principal", cached)

    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiError(ErrorCategory.UNAUTHORIZED, detail="missing bearer token")

    principal = tokens.verify_principal(token, container.settings)

    # The per-IP bucket is checked here too, so a single NAT cannot monopolise
    # throughput by rotating device tokens.
    container.ip_limiter.check(client_ip(request))

    # Tokens are stateless and live ~15 minutes, so either kind can outlive
    # the row it names — `DELETE /v1/me` is what makes the device row
    # disappear, and a signed-out-and-deleted account would do the same for a
    # user row. Without this lookup a stale-but-still-valid token would pass
    # authentication and then fail somewhere downstream on a foreign key, a
    # 500 where the truthful answer is 401 and the client's answer is to
    # re-attest (or re-sign-in). One or two primary-key lookups per
    # authenticated request buys that, on a service whose cheapest endpoint
    # already runs several queries.
    async with container.session_factory() as session:
        if await session.get(Device, principal.device_id) is None:
            raise ApiError(
                ErrorCategory.UNAUTHORIZED, detail="token names a device that no longer exists"
            )
        if principal.kind == "user" and await session.get(User, principal.id) is None:
            raise ApiError(
                ErrorCategory.UNAUTHORIZED, detail="token names a user that no longer exists"
            )

    request.state.principal = principal
    request.state.device_id = principal.device_id
    return principal


async def current_device_id(request: Request, container: ServicesDep) -> str:
    """The device-scoped bearer dependency. Every `/v1` route except `health`
    and `auth/*` depends on this (directly, or via `current_principal`), so an
    unauthenticated generation is unreachable rather than merely discouraged
    (§7.1 row 1).

    Resolves to a real `Device.id` for *either* token kind — a signed-in
    user's token carries its `device_id` claim precisely so this keeps
    working unchanged for every project/version/asset FK and the per-device
    rate limiter, whether or not the caller has ever signed in."""
    principal = await _resolve_principal(request, container)
    return principal.device_id


DeviceDep = Annotated[str, Depends(current_device_id)]


async def current_principal(request: Request, container: ServicesDep) -> tokens.Principal:
    """The full identity behind the bearer token — use this (instead of, or
    alongside, `DeviceDep`) wherever a route's behaviour or credit ownership
    depends on *which kind* of token was presented."""
    return await _resolve_principal(request, container)


PrincipalDep = Annotated[tokens.Principal, Depends(current_principal)]


async def require_user(principal: PrincipalDep) -> str:
    """Accounts spec decision #9: a purchase-sync (or any other call this
    guards) must be rejected outright when the caller is still anonymous —
    not merely discouraged by client UX. Returns the user id."""
    if principal.kind != "user":
        raise ApiError(
            ErrorCategory.UNAUTHORIZED,
            detail="sign-in is required for this action",
        )
    return principal.id


UserDep = Annotated[str, Depends(require_user)]


def credit_owner(principal: PrincipalDep) -> CreditOwner:
    """The ledger owner a credit-consuming or credit-granting call should act
    on: the signed-in user once there is one, the device until then."""
    if principal.kind == "user":
        return CreditOwner(user_id=principal.id)
    return CreditOwner(device_id=principal.id)


OwnerDep = Annotated[CreditOwner, Depends(credit_owner)]
