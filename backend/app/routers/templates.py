"""`GET /v1/templates/catalog` — the template catalogue, for attested devices.

plan/19. The catalogue and its pictures live in a private bucket; this is the
only way to them. Behind `DeviceDep`, like `/v1/me`: signed in or not, but the
device must have attested.
"""

from __future__ import annotations

import gzip
import json
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response

from app.deps import DeviceDep, ServicesDep
from app.services.templates import GcsTemplateStore, TemplateCatalogue, catalogue_for

router = APIRouter(prefix="/v1/templates", tags=["templates"])


def template_store(request: Request, container: ServicesDep) -> GcsTemplateStore | None:
    """The one bucket handle per process (the app-facing catalogue and the admin
    page share it). Tests put their own on `app.state.template_store`."""
    existing = getattr(request.app.state, "template_store", None)
    if existing is not None:
        return existing  # type: ignore[no-any-return]
    bucket = container.settings.templates_bucket
    if not bucket:
        return None
    built = GcsTemplateStore(bucket)
    request.app.state.template_store = built
    return built


def _catalogue(request: Request, container: ServicesDep) -> TemplateCatalogue | None:
    return catalogue_for(
        request.app.state,
        container.settings.templates_bucket,
        container.settings.templates_url_ttl_seconds,
    )


@router.get("/catalog")
async def catalog(request: Request, container: ServicesDep, device: DeviceDep) -> Response:
    del device  # authentication only
    service = _catalogue(request, container)
    if service is None:
        raise HTTPException(404, "Templates are not configured")
    body: dict[str, Any] = await service.catalogue()
    raw = json.dumps(body, separators=(",", ":"), ensure_ascii=False).encode()
    # The links are per request; nothing downstream should keep this.
    headers = {"Cache-Control": "private, no-store", "Vary": "Accept-Encoding"}
    # Over 1 MB of prompts and links for a few hundred templates, a tenth of
    # that gzipped. A phone on mobile data should not have to pull all of it.
    if len(raw) > 1024 and "gzip" in request.headers.get("accept-encoding", "").lower():
        raw = gzip.compress(raw, compresslevel=6)
        headers["Content-Encoding"] = "gzip"
    return Response(raw, media_type="application/json", headers=headers)
