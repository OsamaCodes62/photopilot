"""The app factory.

plan/06-milestone-2-backend.md §11 step 1. Two things happen at startup that are
worth naming: the settings are constructed, which is where a production deploy
against the mock provider crashes instead of quietly serving fake edits
(`config.py`'s validator); and every job a restart orphaned is reaped and
refunded, because a `running` row with a debited credit and no coroutine behind
it will otherwise sit there forever.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.config import Settings, get_settings
from app.deps import build_services
from app.errors import install_exception_handlers
from app.logging import configure_logging, get_logger, install_request_logging
from app.observability import GenerationEvent
from app.providers.registry import aclose_all
from app.routers import (
    admin,
    ads,
    assets,
    auth,
    edits,
    exports,
    health,
    hooks,
    me,
    projects,
    purchases,
    reports,
    templates,
)
from app.services.edits import reap_expired


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    services = app.state.services
    settings: Settings = services.settings
    get_logger().info("startup", env=settings.env, provider=settings.provider)
    await services.event_sink.start()

    if settings.is_production_like:
        # Said out loud once per boot, because it is the one guarantee in §7.1
        # that quietly stops being true the moment this service is scaled: the
        # token buckets live in this process's memory, so N instances serve N
        # times the advertised per-device and per-IP limits. The credit ledger
        # and the daily spend ceiling are database-backed and stay global, so
        # this degrades the throttle rather than removing the spend cap — but
        # an operator reading logs deserves to know which of the two they have.
        get_logger().warning(
            "limits.in_process_only",
            device_rpm=settings.device_rpm,
            ip_rpm=settings.ip_rpm,
            note=(
                "rate limits are per-process; running more than one instance "
                "multiplies them. Move to a shared store or an edge WAF before "
                "scaling out (§7.4)."
            ),
        )

    async with services.session_factory() as session:
        reaped = await reap_expired(session, settings)
        await session.commit()
        for edit in reaped:
            await services.event_sink.emit(
                GenerationEvent.from_edit(edit, environment=settings.env)
            )

    warm_task = None
    if settings.templates_bucket:
        # The first catalogue request on a fresh instance used to pay for
        # importing the Google client, finding credentials and signing every
        # picture link (about seven seconds, at the moment a new install is
        # waiting). Do that now, in the background, so a phone never does.
        warm_task = asyncio.create_task(_warm_templates(app, settings))

    try:
        yield
    finally:
        if warm_task is not None:
            warm_task.cancel()
        # ADR-004: every route the router could have picked, not just the
        # default one — `aclose_all` is dedup-safe for adapters sharing one
        # `httpx.AsyncClient` (see each adapter's own `_owns_client` guard).
        try:
            await aclose_all(services.providers)
        finally:
            try:
                await services.event_sink.close()
            finally:
                await services.engine.dispose()


async def _warm_templates(app: FastAPI, settings: Settings) -> None:
    from app.services.templates import catalogue_for

    log = get_logger()
    try:
        catalogue = catalogue_for(
            app.state, settings.templates_bucket, settings.templates_url_ttl_seconds
        )
        if catalogue is not None:
            await catalogue.catalogue()
            log.info("templates.warmed")
    except Exception as exc:  # warming is an optimisation; never stop the app
        log.warning("templates.warm_failed", error=type(exc).__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    resolved = settings or get_settings()
    configure_logging(resolved)

    app = FastAPI(
        title="PhotoPilot",
        version="0.1.0",
        lifespan=lifespan,
        # The public schema is the client's contract; the docs are not worth
        # exposing on a production origin.
        docs_url=None if resolved.is_production_like else "/docs",
        redoc_url=None,
        openapi_url=None if resolved.is_production_like else "/openapi.json",
    )
    app.state.services = build_services(resolved)

    # No CORSMiddleware, deliberately. Every caller is a native mobile client,
    # which is not subject to the same-origin policy at all, so CORS headers
    # would grant browser access this API has no reason to offer. Recorded here
    # because the absence of a middleware is invisible in a diff: if a browser
    # ever legitimately needs this API, add an explicit allow-list of origins —
    # never `allow_origins=["*"]`, which on an authenticated API is how a
    # hostile page reads a user's photographs.
    install_request_logging(app)
    install_exception_handlers(app)

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(assets.router)
    app.include_router(projects.router)
    app.include_router(edits.router)
    app.include_router(exports.router)
    app.include_router(me.router)
    app.include_router(ads.router)
    app.include_router(purchases.router)
    app.include_router(reports.router)
    app.include_router(templates.router)
    # Operator writes; mounted only when the admin token is configured.
    admin.install(app, resolved)
    # Supabase's Send Email hook; mounted only when it and Brevo are configured.
    hooks.install(app, resolved)

    if resolved.env in ("local", "ci") and resolved.s3_endpoint_url is None:
        # The filesystem store cannot mint a real presigned URL, so it needs a
        # route to hand its opaque tokens back to. Mounted only where that
        # store is the one in use — see app/storage/local.py, which is explicit
        # that it is a development convenience and not a security boundary.
        from app.storage.local import local_object_router

        app.include_router(local_object_router)

    return app


app = create_app()
