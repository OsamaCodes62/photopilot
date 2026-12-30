"""Upload: presign, PUT direct to the bucket, then commit.

plan/06-milestone-2-backend.md §7.1 row 5 and §8. FastAPI never streams a 12 MP
JPEG through a Python process — that is how a single uvicorn worker becomes a
memory incident — so the bytes go straight to object storage on a presigned URL
and the service only ever handles the metadata.

`commit` is where the client's declaration stops being trusted. It re-reads the
object and checks the real mime, the real size and the real dimensions, because
a 200 MB "image" is memory exhaustion and a non-image is a parser exploit
surface.
"""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Request, status
from sqlalchemy import select

from app.db.models import Asset
from app.deps import DeviceDep, ServicesDep, SessionDep, StoreDep, client_ip
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.imaging.geometry import probe_dimensions, sniff_mime
from app.schemas import AssetCreate, AssetCreated, AssetView
from app.storage.keys import incoming_key

router = APIRouter(prefix="/v1/assets", tags=["assets"])

EXTENSION = {"image/jpeg": "jpg", "image/png": "png"}

#: What the pipeline can actually decode — Pillow has no HEIC decoder without a
#: plugin, so this is the whole accepted set, and `AssetCreate.mime_type`
#: declares exactly these two.
#:
#: HEIC used to be accepted as a *declared* mime here and then refused at
#: `commit`, which meant an iPhone photo that reached the API unconverted
#: burned a presign, a full upload and a round trip before failing — for a
#: reason the caller could have been told in the first response. The client
#: converts to JPEG on import (`mobile/src/domain/createProject.ts`), so the
#: only caller that would ever send HEIC is one that skipped that step, and it
#: is better served by a 400 on `POST /v1/assets`.
#:
#: `sniff_mime` still recognises HEIC on the way in, and `commit` still checks
#: the real bytes against this set — that path now catches the *other* case: a
#: caller that declared `image/jpeg` and uploaded HEIC anyway.
DECODABLE = {"image/jpeg", "image/png"}


@router.post("", response_model=AssetCreated, status_code=status.HTTP_201_CREATED)
async def create_asset(
    request: Request,
    payload: AssetCreate,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> AssetCreated:
    settings = container.settings
    container.device_limiter.check(device_id)
    container.ip_limiter.check(client_ip(request))

    if payload.byte_size > settings.max_upload_bytes:
        # 413 before any bytes move — the point of declaring the size up front.
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"declared {payload.byte_size} > {settings.max_upload_bytes}",
        )

    asset_id = new_id()
    key = incoming_key(device_id, asset_id, EXTENSION[payload.mime_type])
    url, ttl = await store.presigned_put(key, payload.mime_type, payload.byte_size)

    session.add(
        Asset(
            id=asset_id,
            device_id=device_id,
            storage_key=key,
            declared_mime_type=payload.mime_type,
            declared_byte_size=payload.byte_size,
            declared_width=payload.width,
            declared_height=payload.height,
        )
    )
    await session.commit()
    return AssetCreated(asset_id=asset_id, upload_url=url, expires_in=ttl)


@router.post("/{asset_id}/commit", response_model=AssetView)
async def commit_asset(
    asset_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> AssetView:
    result = await session.execute(
        select(Asset).where(Asset.id == asset_id, Asset.device_id == device_id)
    )
    asset = result.scalar_one_or_none()
    if asset is None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such asset")
    if asset.objects_purged_at is not None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="upload expired; upload it again")

    meta = await store.head(asset.storage_key)
    if meta is None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="object was never uploaded")
    if meta.byte_size > container.settings.max_upload_bytes:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"actual {meta.byte_size} bytes",
        )

    data = await store.get_bytes(asset.storage_key)
    actual_mime = sniff_mime(data)
    if actual_mime is None or actual_mime not in DECODABLE:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            detail=f"undecodable or disallowed content: {actual_mime}",
        )
    if actual_mime != asset.declared_mime_type:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            detail=f"declared {asset.declared_mime_type}, actual {actual_mime}",
        )

    width, height = probe_dimensions(data)
    asset.mime_type = actual_mime
    asset.byte_size = meta.byte_size
    asset.width = width
    asset.height = height
    asset.committed_at = datetime.now(UTC)
    await session.commit()

    return AssetView(asset_id=asset.id, width=width, height=height, mime_type=actual_mime)
