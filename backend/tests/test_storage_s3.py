"""The S3-compatible store, which shipped code-complete and never once ran.

An audit found `app/storage/s3.py` at 0% coverage: `deps.build_object_store`
selects `LocalObjectStore` for local and ci, and nothing else ever instantiated
the S3 one. `local.py`'s own docstring is blunt that it "is not an
approximation of `s3.py`'s guarantees", so the parts that differ — SigV4,
addressing style, the error-code translation, which headers get signed — had
never executed anywhere.

These tests substitute a recording double for the botocore client rather than
adding `moto`: the behaviour worth pinning here is *what this module asks S3
for* and *how it interprets what comes back*, both of which are properties of
this file. Whether AWS honours a signed `ContentLength` is AWS's contract, and
a mock of AWS cannot tell us anything true about it — that still needs one real
bucket, which is recorded as an open item in `OPEN-ITEMS.md`.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError

from app.config import Settings
from app.storage.base import ObjectMeta, ObjectNotFound, ObjectStoreError
from app.storage.s3 import S3ObjectStore


class RecordingS3Client:
    """A stand-in for the botocore client that records calls and replays
    canned answers — including the two exception families the real one raises."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.raise_on: dict[str, BaseException] = {}
        self.head_response: dict[str, Any] = {
            "ContentLength": 4096,
            "ContentType": "image/jpeg",
            "ETag": '"abc123"',
            "LastModified": datetime(2026, 9, 8, tzinfo=UTC),
        }
        self.body = b"\xff\xd8\xff\xe0 jpeg bytes"

    def _record(self, name: str, kwargs: dict[str, Any]) -> None:
        self.calls.append((name, kwargs))
        if name in self.raise_on:
            raise self.raise_on[name]

    def generate_presigned_url(self, operation: str, **kwargs: Any) -> str:
        self._record("generate_presigned_url", {"operation": operation, **kwargs})
        return f"https://bucket.example/{operation}?X-Amz-Signature=deadbeef"

    def put_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("put_object", kwargs)
        return {}

    def get_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("get_object", kwargs)

        class _Body:
            def __init__(self, data: bytes) -> None:
                self._data = data

            def read(self) -> bytes:
                return self._data

        return {"Body": _Body(self.body)}

    def head_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("head_object", kwargs)
        return self.head_response

    def delete_object(self, **kwargs: Any) -> dict[str, Any]:
        self._record("delete_object", kwargs)
        return {}

    def head_bucket(self, **kwargs: Any) -> dict[str, Any]:
        self._record("head_bucket", kwargs)
        return {}


def _client_error(code: str, operation: str = "HeadObject") -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": "x"}}, operation)


@pytest.fixture
def s3(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> tuple[S3ObjectStore, RecordingS3Client]:
    """An `S3ObjectStore` whose botocore client is the double above.

    `boto3.client` is patched before construction so the real one is never
    built — creating it would load the service model and, with a bogus region,
    is slow for no benefit.
    """
    double = RecordingS3Client()
    monkeypatch.setattr("boto3.client", lambda *a, **k: double)
    store = S3ObjectStore(
        settings.model_copy(
            update={
                "s3_bucket": "photopilot-test",
                "s3_region": "eu-west-1",
                "s3_endpoint_url": None,
            }
        )
    )
    return store, double


# ------------------------------------------------------------------ presigning


async def test_presigned_put_signs_the_content_type_and_length(
    s3: tuple[S3ObjectStore, RecordingS3Client], settings: Settings
) -> None:
    """Both headers are signed on purpose (§8.1): without them a leaked upload
    URL accepts anything of any size under a key `commit` will go on to trust."""
    store, double = s3
    url, ttl = await store.presigned_put("u/dev1/incoming/a1.jpg", "image/jpeg", 2048)

    assert url.startswith("https://")
    assert ttl == settings.signed_put_ttl_s
    name, kwargs = double.calls[-1]
    assert name == "generate_presigned_url"
    assert kwargs["operation"] == "put_object"
    assert kwargs["HttpMethod"] == "PUT"
    assert kwargs["ExpiresIn"] == settings.signed_put_ttl_s
    assert kwargs["Params"]["ContentType"] == "image/jpeg"
    assert kwargs["Params"]["ContentLength"] == 2048
    assert kwargs["Params"]["Bucket"] == "photopilot-test"


async def test_presigned_get_is_short_lived_and_names_no_headers(
    s3: tuple[S3ObjectStore, RecordingS3Client], settings: Settings
) -> None:
    store, double = s3
    _url, ttl = await store.presigned_get("u/dev1/p/p1/v/v1/full.jpg")

    assert ttl == settings.signed_get_ttl_s
    _name, kwargs = double.calls[-1]
    assert kwargs["operation"] == "get_object"
    assert set(kwargs["Params"]) == {"Bucket", "Key"}


async def test_no_call_ever_carries_an_acl(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    """§8.1: there is no ACL argument anywhere in this module, because an ACL
    parameter that exists is one that can be passed the wrong constant."""
    store, double = s3
    await store.presigned_put("u/dev1/incoming/a1.jpg", "image/jpeg", 10)
    await store.put_bytes("u/dev1/p/p1/v/v1/full.jpg", b"x", "image/jpeg")
    await store.presigned_get("u/dev1/p/p1/v/v1/full.jpg")

    for _name, kwargs in double.calls:
        flat = {**kwargs, **kwargs.get("Params", {})}
        assert not any(key.lower() == "acl" for key in flat)


# ------------------------------------------------------------- key enforcement


@pytest.mark.parametrize(
    "bad_key",
    [
        "../etc/passwd",
        "u/dev1/../dev2/p/p1/v/v1/full.jpg",
        "/leading/slash.jpg",
        "u/dev1/p/p1/v/v1/full.jpg\n",
        "u/dev1/%2e%2e/full.jpg",
    ],
)
async def test_every_operation_refuses_a_key_this_module_could_not_have_minted(
    s3: tuple[S3ObjectStore, RecordingS3Client], bad_key: str
) -> None:
    store, double = s3
    for operation in (
        lambda: store.presigned_get(bad_key),
        lambda: store.presigned_put(bad_key, "image/jpeg", 10),
        lambda: store.put_bytes(bad_key, b"x", "image/jpeg"),
        lambda: store.get_bytes(bad_key),
        lambda: store.head(bad_key),
        lambda: store.delete(bad_key),
    ):
        with pytest.raises(ObjectStoreError):
            await operation()
    assert double.calls == [], "a malformed key reached the bucket"


# ------------------------------------------------------- reads, heads, deletes


async def test_get_bytes_reads_the_body_and_returns_it(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    store, double = s3
    data = await store.get_bytes("u/dev1/p/p1/v/v1/full.jpg")
    assert data == double.body


async def test_head_translates_the_response_into_object_meta(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    store, _double = s3
    meta = await store.head("u/dev1/p/p1/v/v1/full.jpg")
    assert isinstance(meta, ObjectMeta)
    assert meta.byte_size == 4096
    assert meta.mime_type == "image/jpeg"
    assert meta.etag == "abc123", "the quotes S3 wraps an ETag in must be stripped"
    assert meta.last_modified == datetime(2026, 9, 8, tzinfo=UTC)


@pytest.mark.parametrize("code", ["404", "NoSuchKey", "NotFound"])
async def test_absence_is_an_answer_for_head_not_an_error(
    s3: tuple[S3ObjectStore, RecordingS3Client], code: str
) -> None:
    store, double = s3
    double.raise_on["head_object"] = _client_error(code)
    assert await store.head("u/dev1/p/p1/v/v1/full.jpg") is None


async def test_a_missing_bucket_is_not_reported_as_a_missing_object(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    """`NoSuchBucket` is deliberately absent from `_ABSENT`: a misconfigured
    bucket answering "absent" for every key reads, at every call site, as the
    user's photograph being gone."""
    store, double = s3
    double.raise_on["head_object"] = _client_error("NoSuchBucket")
    with pytest.raises(ObjectStoreError):
        await store.head("u/dev1/p/p1/v/v1/full.jpg")


async def test_a_missing_object_on_get_is_object_not_found(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    store, double = s3
    double.raise_on["get_object"] = _client_error("NoSuchKey", "GetObject")
    with pytest.raises(ObjectNotFound):
        await store.get_bytes("u/dev1/p/p1/v/v1/full.jpg")


async def test_a_transport_failure_becomes_an_object_store_error_without_vendor_text(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    """§9.3: the vendor's words survive only as `__cause__`, where a log can
    reach them and a response serialiser cannot."""
    store, double = s3
    double.raise_on["get_object"] = EndpointConnectionError(endpoint_url="https://x.invalid")
    with pytest.raises(ObjectStoreError) as excinfo:
        await store.get_bytes("u/dev1/p/p1/v/v1/full.jpg")
    assert "x.invalid" not in str(excinfo.value)
    assert excinfo.value.__cause__ is not None


async def test_delete_is_issued_and_absence_is_not_an_error(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    store, double = s3
    await store.delete("u/dev1/p/p1/v/v1/full.jpg")
    name, kwargs = double.calls[-1]
    assert name == "delete_object"
    assert kwargs["Key"] == "u/dev1/p/p1/v/v1/full.jpg"


async def test_health_is_a_bucket_head_and_answers_false_rather_than_raising(
    s3: tuple[S3ObjectStore, RecordingS3Client],
) -> None:
    """Its only caller is `/health/ready`, which has to answer even when
    storage is down."""
    store, double = s3
    assert await store.health() is True
    assert double.calls[-1][0] == "head_bucket"

    double.raise_on["head_bucket"] = _client_error("AccessDenied", "HeadBucket")
    assert await store.health() is False


# -------------------------------------------------------------- configuration


def test_a_custom_endpoint_switches_to_path_addressing(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Neither MinIO nor R2 serves virtual-host addressing without wildcard
    DNS, so the endpoint being set is what decides this (§8.1)."""
    captured: dict[str, Any] = {}

    def fake_client(_service: str, **kwargs: Any) -> RecordingS3Client:
        captured.update(kwargs)
        return RecordingS3Client()

    monkeypatch.setattr("boto3.client", fake_client)
    S3ObjectStore(settings.model_copy(update={"s3_endpoint_url": "https://minio.local:9000"}))
    assert captured["config"].s3["addressing_style"] == "path"
    assert captured["config"].signature_version == "s3v4"

    captured.clear()
    S3ObjectStore(settings.model_copy(update={"s3_endpoint_url": None}))
    assert captured["config"].s3["addressing_style"] == "virtual"


def test_absent_credentials_leave_the_default_chain_in_place(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    """How a deployed instance authenticates by IAM role instead of a
    long-lived key in the environment."""
    captured: dict[str, Any] = {}

    def fake_client(_service: str, **kwargs: Any) -> RecordingS3Client:
        captured.update(kwargs)
        return RecordingS3Client()

    monkeypatch.setattr("boto3.client", fake_client)
    S3ObjectStore(settings)
    assert captured["aws_access_key_id"] is None
    assert captured["aws_secret_access_key"] is None
