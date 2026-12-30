"""The signed-in account's name and profile photo.

Design/design_handoff_profile. Two things are deliberately NOT here:

* **Cropping for a face.** The client crops before it uploads (the system
  picker's square crop, or a portrait-biased square for a generated result),
  so what arrives is already the picture the person chose. The server only
  makes it square — a defence against a client that skipped that step, not a
  second opinion on framing — and small.
* **Serving the bytes.** A photo is read through a short-lived signed URL,
  re-minted on every `GET /v1/me`, like every other object in the bucket.

The upload itself reuses `POST /v1/assets` + commit, so the size, mime and
dimension checks there are the ones that apply here too; this module copies
the committed upload out of `incoming/` (which the GC sweeps after a day) into
the account's own key.
"""

from __future__ import annotations

from io import BytesIO

from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Asset, User
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.imaging.geometry import encode_jpeg
from app.logging import get_logger
from app.schemas import ProfileView
from app.storage.base import ObjectStore, ObjectStoreError
from app.storage.keys import avatar_key

_log = get_logger(__name__)

#: The stored photo's edge. The largest place it is drawn is the 104pt avatar,
#: 312 px at 3x; 512 leaves room for a future larger frame without storing a
#: full-resolution selfie nobody asked the server to keep.
AVATAR_EDGE = 512
NAME_MAX = 80


def clean_name(raw: str | None) -> str | None:
    """Collapsed whitespace, capped, and `None` for nothing at all."""
    if raw is None:
        return None
    name = " ".join(raw.split())[:NAME_MAX].strip()
    return name or None


async def load_user(session: AsyncSession, user_id: str) -> User:
    user = await session.get(User, user_id)
    if user is None:
        # The token verifies but the account is gone — deleted from another
        # phone. Same answer `current_device_id` gives a deleted device.
        raise ApiError(ErrorCategory.UNAUTHORIZED, detail="account no longer exists")
    return user


async def view(store: ObjectStore, user: User) -> ProfileView:
    avatar_url = None
    avatar_id = None
    if user.avatar_key:
        try:
            avatar_url, _ = await store.presigned_get(user.avatar_key)
            avatar_id = user.avatar_key.rsplit("/", 1)[-1].removesuffix(".jpg")
        except ObjectStoreError:
            # The initials are a correct fallback; a 500 on the whole
            # profile because one signed URL failed is not.
            _log.warning("profile.avatar_url_failed", user_id=user.id)
    return ProfileView(
        name=user.display_name,
        email=user.email,
        avatar_url=avatar_url,
        avatar_id=avatar_id,
    )


def square_avatar(data: bytes) -> bytes:
    """Centre-square, upright, `AVATAR_EDGE` px (never upscaled), JPEG."""
    with Image.open(BytesIO(data)) as opened:
        image = ImageOps.exif_transpose(opened).convert("RGB")
    width, height = image.size
    edge = min(width, height)
    left = (width - edge) // 2
    top = (height - edge) // 2
    image = image.crop((left, top, left + edge, top + edge))
    if edge > AVATAR_EDGE:
        image = image.resize((AVATAR_EDGE, AVATAR_EDGE), Image.Resampling.LANCZOS)
    return encode_jpeg(image, quality=88)


async def set_avatar(
    session: AsyncSession, store: ObjectStore, user: User, *, asset_id: str, device_id: str
) -> None:
    """Make a committed upload from this device the account's photo.

    Write the new object, then point the row at it, then delete the old
    object — so a crash between any two steps leaves either the old photo or
    the new one showing, never a row naming a missing object.
    """
    asset = (
        await session.execute(
            select(Asset).where(Asset.id == asset_id, Asset.device_id == device_id)
        )
    ).scalar_one_or_none()
    if asset is None or asset.committed_at is None:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such committed asset"
        )
    if asset.objects_purged_at is not None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="upload expired; upload it again")

    try:
        data = await store.get_bytes(asset.storage_key)
    except ObjectStoreError as exc:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="upload is gone") from exc
    try:
        photo = square_avatar(data)
    except (OSError, ValueError) as exc:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="undecodable avatar") from exc

    key = avatar_key(user.id, new_id())
    await store.put_bytes(key, photo, "image/jpeg")
    previous = user.avatar_key
    user.avatar_key = key
    await session.flush()
    if previous:
        await _delete_quietly(store, previous, user.id)


async def remove_avatar(store: ObjectStore, user: User) -> None:
    previous = user.avatar_key
    user.avatar_key = None
    if previous:
        await _delete_quietly(store, previous, user.id)


async def _delete_quietly(store: ObjectStore, key: str, user_id: str) -> None:
    # A superseded photo that failed to delete is an orphan under the
    # account's own prefix, not a visible fault; account deletion is where a
    # failure has to be loud (services/account.py).
    try:
        await store.delete(key)
    except ObjectStoreError:
        _log.warning("profile.avatar_delete_failed", user_id=user_id)
