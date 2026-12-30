"""A filesystem `ObjectStore`, for local development and tests only.

**This is not a security boundary.** It is a development convenience, and it is
worth being blunt about what it is not: the `/_local-objects/{token}` URLs it
mints are signed with a secret that is regenerated on every process start, the
bytes sit unencrypted in a directory on the developer's laptop, there is no
bucket policy, no lifecycle rule, no audit trail and no server-side encryption.
Nothing about it should be read as an approximation of `s3.py`'s guarantees.

It exists because plan/06-milestone-2-backend.md §8.1 assumes a MinIO container
and this host has no Docker. Without it every test that touches storage would
need a network, and a test suite that needs a network is a test suite that gets
skipped. The constructor refuses to build outside `local` and `ci` so this
cannot become the thing that is running in front of real users' photographs.

Fidelity is deliberately partial. The signed PUT carries the declared mime type
and byte size in its token so the route that later serves these URLs can enforce
what S3 enforces in the signature — but nothing here has enforced it yet, and a
test that passes against this store has not proved anything about S3's
signing.
"""

from __future__ import annotations

import asyncio
import base64
import hmac
import json
import os
import secrets
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from fastapi import APIRouter, HTTPException, Request, Response

from app.config import Settings
from app.deps import ServicesDep
from app.storage.base import ObjectMeta, ObjectNotFound, ObjectStoreError
from app.storage.keys import is_safe_key

URL_PREFIX: Final = "/_local-objects"

#: The scheme only ever mints these three extensions, and `mimetypes` disagrees
#: with itself across platforms on HEIC, so the map is explicit rather than
#: inherited from whatever is in the OS's mime database.
_MIME_BY_SUFFIX: Final[dict[str, str]] = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".heic": "image/heic",
}


@dataclass(frozen=True, slots=True)
class LocalGrant:
    """What a `/_local-objects/{token}` request is allowed to do.

    `mime_type` and `byte_size` are populated for a PUT grant, mirroring the
    headers `s3.py` pins into the signature, so the route that eventually serves
    these URLs has the same two facts to check.
    """

    key: str
    method: str
    mime_type: str | None = None
    byte_size: int | None = None


class LocalObjectStore:
    """`ObjectStore` backed by a directory tree under `base_dir`."""

    def __init__(self, base_dir: Path | str, settings: Settings) -> None:
        if settings.env not in ("local", "ci"):
            raise RuntimeError(
                "LocalObjectStore is a development convenience and is not a "
                f"storage backend for env={settings.env!r}; use S3ObjectStore"
            )
        self._root = Path(base_dir).resolve()
        self._root.mkdir(parents=True, exist_ok=True)
        self._put_ttl = settings.signed_put_ttl_s
        self._get_ttl = settings.signed_get_ttl_s
        self._base_url = ""
        # Per-process, so a token cannot outlive the process that minted it.
        # Restarting the dev server invalidates every outstanding URL, which is
        # the honest behaviour for something that is not a real signer.
        self._secret = secrets.token_bytes(32)

    def with_base_url(self, base_url: str) -> LocalObjectStore:
        """Absolute URLs, for the cases where a relative one will not do — a
        simulator on another host cannot resolve `/_local-objects/...`."""
        self._base_url = base_url.rstrip("/")
        return self

    # ------------------------------------------------------------ path mapping

    def _path(self, key: str) -> Path:
        if not is_safe_key(key):
            raise ObjectStoreError("refusing to address a malformed key")
        path = (self._root / key).resolve()
        # `is_safe_key` has already rejected `..`, so this is the belt to that
        # braces: a symlink inside the tree could still point out of it, and the
        # thing on the other side is the developer's home directory.
        if not path.is_relative_to(self._root):
            raise ObjectStoreError("refusing to address a path outside the store")
        return path

    # ------------------------------------------------------------------ tokens

    def _mint(self, grant: LocalGrant, ttl: int) -> str:
        payload = json.dumps(
            {
                "k": grant.key,
                "m": grant.method,
                "t": grant.mime_type,
                "n": grant.byte_size,
                "e": int(time.time()) + ttl,
            },
            separators=(",", ":"),
            sort_keys=True,
        ).encode("utf-8")
        signature = hmac.new(self._secret, payload, "sha256").digest()
        return f"{_b64(payload)}.{_b64(signature[:16])}"

    def resolve_token(self, token: str, method: str) -> LocalGrant:
        """Verify a token and say what it permits.

        Raises `ObjectStoreError` for anything wrong — bad shape, bad signature,
        expired, or the wrong method — because a route that cannot tell those
        apart cannot leak which one it was.
        """
        encoded, _, signature = token.partition(".")
        if not signature:
            raise ObjectStoreError("malformed token")
        try:
            payload = _unb64(encoded)
            expected = hmac.new(self._secret, payload, "sha256").digest()[:16]
            if not hmac.compare_digest(_unb64(signature), expected):
                raise ObjectStoreError("bad token")
            claims: dict[str, Any] = json.loads(payload)
        except ObjectStoreError:
            raise
        except (ValueError, TypeError) as exc:
            raise ObjectStoreError("malformed token") from exc
        if int(claims["e"]) < int(time.time()):
            raise ObjectStoreError("expired token")
        if claims["m"] != method:
            raise ObjectStoreError("bad token")
        key = str(claims["k"])
        if not is_safe_key(key):
            raise ObjectStoreError("bad token")
        return LocalGrant(
            key=key,
            method=method,
            mime_type=claims["t"],
            byte_size=claims["n"],
        )

    def _url(self, token: str) -> str:
        return f"{self._base_url}{URL_PREFIX}/{token}"

    # --------------------------------------------------------------- interface

    async def presigned_put(self, key: str, mime_type: str, byte_size: int) -> tuple[str, int]:
        self._path(key)
        grant = LocalGrant(key=key, method="PUT", mime_type=mime_type, byte_size=byte_size)
        return self._url(self._mint(grant, self._put_ttl)), self._put_ttl

    async def presigned_get(self, key: str) -> tuple[str, int]:
        self._path(key)
        grant = LocalGrant(key=key, method="GET")
        return self._url(self._mint(grant, self._get_ttl)), self._get_ttl

    async def put_bytes(self, key: str, data: bytes, mime_type: str) -> None:
        path = self._path(key)

        def _write() -> None:
            path.parent.mkdir(parents=True, exist_ok=True)
            # Write-then-rename, so an interrupted write leaves no half-object
            # at a key the rest of the server would treat as complete — the
            # same reason 06 §8.5 makes the client download to a temp path.
            staging = path.with_name(f"{path.name}.{secrets.token_hex(8)}.part")
            try:
                staging.write_bytes(data)
                os.replace(staging, path)
            except OSError as exc:
                staging.unlink(missing_ok=True)
                raise ObjectStoreError("put failed") from exc

        await asyncio.to_thread(_write)

    async def get_bytes(self, key: str) -> bytes:
        path = self._path(key)

        def _read() -> bytes:
            try:
                return path.read_bytes()
            except FileNotFoundError as exc:
                raise ObjectNotFound(key) from exc
            except OSError as exc:
                raise ObjectStoreError("get failed") from exc

        return await asyncio.to_thread(_read)

    async def head(self, key: str) -> ObjectMeta | None:
        path = self._path(key)

        def _head() -> ObjectMeta | None:
            try:
                stat = path.stat()
            except FileNotFoundError:
                return None
            except OSError as exc:
                raise ObjectStoreError("head failed") from exc
            if not path.is_file():
                return None
            return ObjectMeta(
                key=key,
                byte_size=stat.st_size,
                # There is nowhere to keep the stored content type, so it is
                # inferred from the key's own extension. S3 returns what was
                # uploaded; a test that depends on the difference is testing
                # this store rather than the server.
                mime_type=_MIME_BY_SUFFIX.get(path.suffix.lower(), "application/octet-stream"),
            )

        return await asyncio.to_thread(_head)

    async def delete(self, key: str) -> None:
        path = self._path(key)

        def _delete() -> None:
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                raise ObjectStoreError("delete failed") from exc

        await asyncio.to_thread(_delete)

    async def health(self) -> bool:
        def _probe() -> bool:
            probe = self._root / ".health"
            try:
                probe.write_bytes(b"")
                probe.unlink(missing_ok=True)
            except OSError:
                return False
            return True

        return await asyncio.to_thread(_probe)


local_object_router = APIRouter(tags=["local-objects"])
"""Serves the opaque `/_local-objects/{token}` URLs `LocalObjectStore` mints.

Mounted by `app/main.py` only when a `LocalObjectStore` is actually in use
(local/ci with no `s3_endpoint_url`). The route reaches into `container.store`
rather than building its own store, because the signing secret lives on that
one instance — a second `LocalObjectStore` would reject every token the first
one minted.
"""


@local_object_router.put(f"{URL_PREFIX}/{{token}}", include_in_schema=False)
async def put_local_object(token: str, request: Request, container: ServicesDep) -> Response:
    store = container.store
    if not isinstance(store, LocalObjectStore):
        raise HTTPException(status_code=404, detail="not found")
    try:
        grant = store.resolve_token(token, "PUT")
    except ObjectStoreError as exc:
        raise HTTPException(status_code=403, detail="invalid or expired token") from exc
    body = await request.body()
    if grant.byte_size is not None and len(body) != grant.byte_size:
        raise HTTPException(status_code=400, detail="byte size does not match the presigned grant")
    await store.put_bytes(grant.key, body, grant.mime_type or "application/octet-stream")
    return Response(status_code=200)


@local_object_router.get(f"{URL_PREFIX}/{{token}}", include_in_schema=False)
async def get_local_object(token: str, container: ServicesDep) -> Response:
    store = container.store
    if not isinstance(store, LocalObjectStore):
        raise HTTPException(status_code=404, detail="not found")
    try:
        grant = store.resolve_token(token, "GET")
    except ObjectStoreError as exc:
        raise HTTPException(status_code=403, detail="invalid or expired token") from exc
    try:
        data = await store.get_bytes(grant.key)
    except ObjectNotFound as exc:
        raise HTTPException(status_code=404, detail="object not found") from exc
    meta = await store.head(grant.key)
    media_type = meta.mime_type if meta is not None else "application/octet-stream"
    return Response(content=data, media_type=media_type)


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _unb64(encoded: str) -> bytes:
    return base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
