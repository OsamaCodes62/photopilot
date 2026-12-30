"""The object-store abstraction.

plan/06-milestone-2-backend.md §8. Two implementations satisfy it: `s3.py`
against any S3-compatible bucket, and `local.py` against the filesystem, because
this host has no Docker and therefore no MinIO to develop against.

The interface is deliberately narrow, and it is async. Every method on the real
implementation ends in a blocking socket call, so a synchronous protocol would
invite a service to stall the event loop under load and would be a silent
performance cliff rather than a compile error.

Bulk transfer is **not** here. Uploads and downloads go direct to the bucket via
the presigned URLs, because FastAPI streaming a 12 MP JPEG through a Python
process is how one uvicorn worker becomes a memory incident (§8.1). `put_bytes`
and `get_bytes` exist for the objects the server itself produces and consumes —
derivatives, exports, and the source it hands the provider — and for nothing
else.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol, runtime_checkable


class ObjectStoreError(Exception):
    """A storage failure, with the vendor's words already discarded.

    Nothing outside this package handles a `botocore.ClientError`. That is not
    tidiness: §9.3's rule is that provider text never reaches a user, and the
    cheapest way to guarantee it is that the type carrying provider text never
    escapes the module that produced it.
    """


class ObjectNotFound(ObjectStoreError):
    """The key does not exist. Distinct from every other failure because a
    missing object is a normal outcome — an expired lifecycle rule, an
    abandoned upload — and a 5xx is not."""


@dataclass(frozen=True, slots=True)
class ObjectMeta:
    """What `head` can establish about a stored object without reading it.

    `byte_size` and `mime_type` are the reason the type exists: at commit the
    server re-validates the object against what the client declared (§7.1 row
    5), because a declaration is a claim and not a fact.
    """

    key: str
    byte_size: int
    mime_type: str
    etag: str | None = None
    last_modified: datetime | None = None


@runtime_checkable
class ObjectStore(Protocol):
    async def presigned_put(self, key: str, mime_type: str, byte_size: int) -> tuple[str, int]:
        """A URL the device may `PUT` exactly this object to, and its TTL in
        seconds.

        Both `mime_type` and `byte_size` are pinned into the signature. An
        unpinned upload URL is a URL that can be replayed to store something
        else, or something enormous, under a key the server will later trust.
        """
        ...

    async def presigned_get(self, key: str) -> tuple[str, int]:
        """A URL to read one object, and its TTL in seconds.

        A signed URL is not a share link (§8.3). `GET /projects/{pid}` mints
        fresh ones on every call, so the TTL can stay short enough that a URL
        pasted into a chat has expired before it is useful.
        """
        ...

    async def put_bytes(self, key: str, data: bytes, mime_type: str) -> None: ...

    async def get_bytes(self, key: str) -> bytes:
        """Raises `ObjectNotFound` if the key is absent."""
        ...

    async def head(self, key: str) -> ObjectMeta | None:
        """`None` for an absent key — absence is an answer here, not an error."""
        ...

    async def delete(self, key: str) -> None:
        """Idempotent: deleting an absent key succeeds."""
        ...

    async def health(self) -> bool:
        """Whether the bucket is reachable and writable by these credentials.

        Returns a bool rather than raising, because its only caller is
        `GET /health/ready`, which must answer even when storage is down.
        """
        ...
