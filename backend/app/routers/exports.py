"""Export a version at a chosen size.

plan/06-milestone-2-backend.md §6.2 and §8.2. Two things are decided
server-side and never by the client: the pixel target, and whether the visible
PhotoPilot mark is composited. A client that applies its own watermark is a
client that can be patched not to, so the `{marked|clean}` variant comes from
the entitlement on the device row and the marked and clean renditions are
different objects under different keys.
"""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.db.models import Device
from app.deps import DeviceDep, ServicesDep, SessionDep, StoreDep
from app.imaging.geometry import EXPORT_LONG_EDGE, derive, probe_dimensions
from app.imaging.watermark import apply_mark
from app.schemas import ExportView, Quality
from app.services.projects import require_version
from app.storage.keys import Variant, export_key

router = APIRouter(prefix="/v1/versions", tags=["exports"])


@router.get("/{version_id}/export", response_model=ExportView)
async def export_version(
    version_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
    quality: Quality = Query(default="standard"),
) -> ExportView:
    version = await require_version(session, version_id, device_id)
    device = await session.get(Device, device_id)
    from app.services.purchases import is_subscribed

    subscribed = is_subscribed(device)

    variant: Variant = "clean" if subscribed else "marked"
    key = export_key(device_id, version.project_id, version.id, quality, variant)

    existing = await store.head(key)
    if existing is None:
        master = await store.get_bytes(version.storage_key)
        # `derive` never upscales, so a "High / 4032 px" export from a master
        # generated at 2K is clamped to the master's own long edge. That is the
        # honest outcome of ADR-003 row 9's "generate once at the tier's max"
        # meeting §13's economics, and it is why the free tier's High export is
        # the same pixels as its Standard one. Recorded rather than hidden.
        rendition = derive(master, EXPORT_LONG_EDGE[quality])
        if not subscribed:
            rendition = apply_mark(rendition)
        await store.put_bytes(key, rendition, "image/jpeg")
        width, height = probe_dimensions(rendition)
    else:
        width, height = probe_dimensions(await store.get_bytes(key))

    url, ttl = await store.presigned_get(key)
    return ExportView(
        url=url,
        width=width,
        height=height,
        expires_in=ttl,
        watermarked=not subscribed,
    )
