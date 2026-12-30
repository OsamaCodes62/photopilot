"""The S3-compatible object store.

plan/06-milestone-2-backend.md §8.1 to §8.3. Written against the S3 API rather than
against AWS: honouring `settings.s3_endpoint_url` is the whole of what it takes
to run the same code against Cloudflare R2, Backblaze B2 or a MinIO container,
and the bucket is the one piece of infrastructure most likely to be moved for
egress pricing.

**Every object is private.** There is no public-read prefix and no `ACL`
argument anywhere in this file — not `private`, not any other value. An ACL
parameter that exists is an ACL parameter that can be passed the wrong constant,
and the consequence of that mistake is a photograph of a person reachable by
guessing a key.

boto3 is synchronous. Every call it makes ends in a blocking socket read, so
each one goes through `asyncio.to_thread`; a single `head_object` against a slow
endpoint on the event loop stalls every other request in the worker. The client
itself is created once and shared, which is correct — a botocore client is
thread-safe, and creating one per call reloads the service model from disk and
costs more than the request.
"""

from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.config import Settings
from app.storage.base import ObjectMeta, ObjectNotFound, ObjectStoreError
from app.storage.keys import is_safe_key

#: Codes that mean "this object is not there", and nothing else. `NoSuchBucket`
#: is deliberately absent: a missing or misnamed bucket is a configuration
#: failure, and reporting it as `ObjectNotFound` would let `head()` answer
#: "absent" for every key in a deployment pointed at the wrong bucket — which
#: reads, at every call site, as "the user's photograph is gone".
_ABSENT = frozenset({"404", "NoSuchKey", "NotFound"})


def _error_code(exc: ClientError) -> str:
    code = exc.response.get("Error", {}).get("Code", "")
    return str(code)


class S3ObjectStore:
    """`ObjectStore` against any S3-compatible bucket."""

    def __init__(self, settings: Settings) -> None:
        self._bucket = settings.s3_bucket
        self._put_ttl = settings.signed_put_ttl_s
        self._get_ttl = settings.signed_get_ttl_s
        access_key = settings.s3_access_key_id
        secret_key = settings.s3_secret_access_key
        self._client = boto3.client(
            "s3",
            region_name=settings.s3_region,
            endpoint_url=settings.s3_endpoint_url,
            # None leaves boto3's default credential chain in place, which is
            # how a deployed instance authenticates by IAM role rather than by
            # a long-lived key sitting in the environment.
            aws_access_key_id=access_key.get_secret_value() if access_key else None,
            aws_secret_access_key=secret_key.get_secret_value() if secret_key else None,
            config=Config(
                # SigV4 is not the default for every region and is the only
                # signature R2, B2 and MinIO accept on a presigned URL.
                signature_version="s3v4",
                # A custom endpoint is a non-AWS bucket, and neither MinIO nor
                # R2 serves virtual-host addressing without wildcard DNS.
                s3={
                    "addressing_style": "path" if settings.s3_endpoint_url else "virtual",
                },
                retries={"max_attempts": 3, "mode": "standard"},
                connect_timeout=5,
                read_timeout=30,
                # Matched to the default thread-pool width, so a burst of
                # concurrent `to_thread` calls queues on the executor rather
                # than on a connection pool of ten.
                max_pool_connections=32,
            ),
        )

    def _checked(self, key: str) -> str:
        """Nothing is signed, read or deleted under a key this module could not
        have minted (see `keys.is_safe_key`)."""
        if not is_safe_key(key):
            raise ObjectStoreError("refusing to address a malformed key")
        return key

    async def presigned_put(self, key: str, mime_type: str, byte_size: int) -> tuple[str, int]:
        self._checked(key)
        params: dict[str, Any] = {
            "Bucket": self._bucket,
            "Key": key,
            # Both are signed headers, so the device must send exactly this
            # content type and exactly this many bytes. Without them a leaked
            # URL uploads anything of any size under a key the commit step
            # will go on to trust.
            "ContentType": mime_type,
            "ContentLength": byte_size,
        }
        url = await self._call(
            self._client.generate_presigned_url,
            "put_object",
            Params=params,
            ExpiresIn=self._put_ttl,
            HttpMethod="PUT",
        )
        return str(url), self._put_ttl

    async def presigned_get(self, key: str) -> tuple[str, int]:
        self._checked(key)
        url = await self._call(
            self._client.generate_presigned_url,
            "get_object",
            Params={"Bucket": self._bucket, "Key": key},
            ExpiresIn=self._get_ttl,
            HttpMethod="GET",
        )
        return str(url), self._get_ttl

    async def put_bytes(self, key: str, data: bytes, mime_type: str) -> None:
        self._checked(key)
        await self._call(
            self._client.put_object,
            Bucket=self._bucket,
            Key=key,
            Body=data,
            ContentType=mime_type,
        )

    async def get_bytes(self, key: str) -> bytes:
        self._checked(key)

        def _read() -> bytes:
            try:
                response = self._client.get_object(Bucket=self._bucket, Key=key)
            except ClientError as exc:
                if _error_code(exc) in _ABSENT:
                    raise ObjectNotFound(key) from exc
                raise ObjectStoreError("get failed") from exc
            except BotoCoreError as exc:
                raise ObjectStoreError("get failed") from exc
            # Read inside the worker thread: the body is a lazy stream and
            # reading it on the event loop reintroduces exactly the block the
            # thread was there to avoid.
            body: bytes = response["Body"].read()
            return body

        return await asyncio.to_thread(_read)

    async def head(self, key: str) -> ObjectMeta | None:
        self._checked(key)

        def _head() -> ObjectMeta | None:
            try:
                response = self._client.head_object(Bucket=self._bucket, Key=key)
            except ClientError as exc:
                if _error_code(exc) in _ABSENT:
                    return None
                raise ObjectStoreError("head failed") from exc
            except BotoCoreError as exc:
                raise ObjectStoreError("head failed") from exc
            last_modified = response.get("LastModified")
            return ObjectMeta(
                key=key,
                byte_size=int(response.get("ContentLength", 0)),
                mime_type=str(response.get("ContentType", "application/octet-stream")),
                etag=str(response["ETag"]).strip('"') if response.get("ETag") else None,
                last_modified=last_modified if isinstance(last_modified, datetime) else None,
            )

        return await asyncio.to_thread(_head)

    async def delete(self, key: str) -> None:
        self._checked(key)
        # S3's DELETE is already idempotent; an absent key is a 204.
        await self._call(self._client.delete_object, Bucket=self._bucket, Key=key)

    async def health(self) -> bool:
        try:
            await self._call(self._client.head_bucket, Bucket=self._bucket)
        except ObjectStoreError:
            return False
        return True

    async def _call(self, fn: Any, *args: Any, **kwargs: Any) -> Any:
        """One place where a botocore exception becomes an `ObjectStoreError`.

        The vendor's message is kept only as `__cause__`, where a traceback in
        the log can reach it and a response serialiser cannot.
        """

        def _run() -> Any:
            try:
                return fn(*args, **kwargs)
            except (ClientError, BotoCoreError) as exc:
                raise ObjectStoreError(f"{fn.__name__} failed") from exc

        return await asyncio.to_thread(_run)
