"""/v1/templates/catalog hands an attested device the private bucket's
catalogue with a signed link on every picture, and signs nothing it should
not (plan/19)."""

from __future__ import annotations

import json
from datetime import timedelta
from typing import Any

import httpx
import pytest

from app.services.templates import (
    SCHEMA_VERSION,
    TemplateCatalogue,
    is_safe_asset_path,
)
from tests.test_accounts import _attest_device


def _asset(path: str) -> dict[str, str]:
    return {"path": path, "sha256": "abc"}


def _manifest(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "catalogueId": "c1",
        "generatedAt": "2026-10-24T00:00:00Z",
        "styles": [
            {
                "id": "post-cull",
                "assets": {
                    "reference": _asset("assets/aa/post-cull.jpg"),
                    "card": _asset("assets/bb/post-cull.webp"),
                    "examples": [_asset("assets/cc/post-cull-2.jpg")],
                },
                "variants": [{"id": "v2", "assets": {"reference": _asset("assets/dd/v2.jpg")}}],
            }
        ],
    }
    base.update(over)
    return base


class FakeStore:
    def __init__(self, manifest: Any) -> None:
        self.manifest = manifest
        self.reads = 0
        self.signed: list[str] = []
        self.fail_reads = False

    async def read_catalog(self) -> bytes:
        self.reads += 1
        if self.fail_reads:
            raise OSError("bucket down")
        return (
            self.manifest
            if isinstance(self.manifest, bytes)
            else json.dumps(self.manifest).encode()
        )

    def sign(self, path: str, ttl: timedelta) -> str:
        self.signed.append(path)
        return f"https://signed.example/{path}?ttl={int(ttl.total_seconds())}"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_only_plain_paths_under_assets_are_signable() -> None:
    assert is_safe_asset_path("assets/ab/x.jpg")
    for bad in (
        "catalog.json",
        "/assets/x",
        "assets/../x",
        "assets//x",
        "assets/./x",
        "assets\\x",
        "",
        None,
        5,
    ):
        assert not is_safe_asset_path(bad)


@pytest.mark.asyncio
async def test_every_picture_gets_a_link_including_variants_and_examples() -> None:
    store = FakeStore(_manifest())
    result = await TemplateCatalogue(store, url_ttl_seconds=600).catalogue()
    style = result["styles"][0]
    assert (
        style["assets"]["reference"]["url"]
        == "https://signed.example/assets/aa/post-cull.jpg?ttl=600"
    )
    assert style["assets"]["card"]["url"].endswith("assets/bb/post-cull.webp?ttl=600")
    assert style["assets"]["examples"][0]["url"].endswith("assets/cc/post-cull-2.jpg?ttl=600")
    assert style["variants"][0]["assets"]["reference"]["url"].endswith("assets/dd/v2.jpg?ttl=600")
    assert result["urlsExpireInSeconds"] == 300
    # The stored manifest was not edited in place.
    assert "url" not in store.manifest["styles"][0]["assets"]["reference"]


@pytest.mark.asyncio
async def test_a_path_outside_assets_is_never_signed() -> None:
    manifest = _manifest()
    manifest["styles"][0]["assets"]["reference"] = _asset("../secret/key.json")
    manifest["styles"][0]["assets"]["card"] = _asset("catalog.json")
    store = FakeStore(manifest)
    result = await TemplateCatalogue(store).catalogue()
    assets = result["styles"][0]["assets"]
    assert "url" not in assets["reference"] and "url" not in assets["card"]
    assert "../secret/key.json" not in store.signed and "catalog.json" not in store.signed


async def _settled(service: TemplateCatalogue) -> None:
    """Waits for the background refresh a request may have started."""
    if service._refreshing is not None:
        await service._refreshing


@pytest.mark.asyncio
async def test_signing_is_reused_until_half_the_link_lifetime_or_a_new_catalogue() -> None:
    clock = Clock()
    store = FakeStore(_manifest())
    service = TemplateCatalogue(store, url_ttl_seconds=600, clock=clock)
    await service.catalogue()
    first_signs = len(store.signed)
    await service.catalogue()
    assert len(store.signed) == first_signs  # memoised
    clock.now += 301  # past half the lifetime: served now, re-signed behind
    served = await service.catalogue()
    assert served["catalogueId"] == "c1"
    await _settled(service)
    assert len(store.signed) == first_signs * 2
    store.manifest = _manifest(catalogueId="c2")
    clock.now += 61  # the catalogue file is re-read after a minute, behind the request
    assert (await service.catalogue())["catalogueId"] == "c1"
    await _settled(service)
    assert (await service.catalogue())["catalogueId"] == "c2"


@pytest.mark.asyncio
async def test_a_request_never_waits_for_signing_once_a_copy_exists() -> None:
    clock = Clock()
    store = FakeStore(_manifest())
    service = TemplateCatalogue(store, url_ttl_seconds=600, clock=clock)
    await service.catalogue()
    signs = len(store.signed)
    service.invalidate()  # an admin edit
    store.manifest = _manifest(catalogueId="c2")
    assert (await service.catalogue())["catalogueId"] == "c1"  # old copy, instantly
    await _settled(service)
    assert len(store.signed) > signs
    assert (await service.catalogue())["catalogueId"] == "c2"


@pytest.mark.asyncio
async def test_the_catalogue_file_is_read_at_most_once_a_minute() -> None:
    clock = Clock()
    store = FakeStore(_manifest())
    service = TemplateCatalogue(store, clock=clock)
    await service.catalogue()
    await service.catalogue()
    assert store.reads == 1
    clock.now += 61
    await service.catalogue()
    await _settled(service)
    assert store.reads == 2


@pytest.mark.asyncio
async def test_a_stale_copy_beats_no_shelf_but_a_first_failure_is_an_error() -> None:
    from app.errors import ApiError

    clock = Clock()
    store = FakeStore(_manifest())
    service = TemplateCatalogue(store, clock=clock)
    await service.catalogue()
    store.fail_reads = True
    clock.now += 61
    assert (await service.catalogue())["catalogueId"] == "c1"
    await _settled(service)
    assert (await service.catalogue())["catalogueId"] == "c1"

    cold = TemplateCatalogue(store)
    with pytest.raises(ApiError) as caught:
        await cold.catalogue()
    assert caught.value.status_code == 503


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        b"not json",
        json.dumps([]).encode(),
        json.dumps(_manifest(schemaVersion=3)).encode(),
        json.dumps(_manifest(styles="x")).encode(),
    ],
)
async def test_a_malformed_catalogue_is_rejected(payload: bytes) -> None:
    from app.errors import ApiError

    with pytest.raises(ApiError):
        await TemplateCatalogue(FakeStore(payload)).catalogue()


@pytest.mark.asyncio
async def test_endpoint_needs_a_device_and_is_404_without_a_bucket(
    client: httpx.AsyncClient,
) -> None:
    assert (await client.get("/v1/templates/catalog")).status_code == 401
    headers = await _attest_device(client, "templates-device")
    assert (await client.get("/v1/templates/catalog", headers=headers)).status_code == 404


@pytest.mark.asyncio
async def test_endpoint_serves_the_signed_catalogue_uncached(
    app: Any, client: httpx.AsyncClient
) -> None:
    app.state.template_catalogue = TemplateCatalogue(FakeStore(_manifest()))
    headers = await _attest_device(client, "templates-device-2")
    response = await client.get("/v1/templates/catalog", headers=headers)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert body["catalogueId"] == "c1"
    assert body["styles"][0]["assets"]["reference"]["url"].startswith(
        "https://signed.example/assets/aa/"
    )


@pytest.mark.asyncio
async def test_a_big_catalogue_is_sent_gzipped_to_a_client_that_accepts_it(
    app: Any, client: httpx.AsyncClient
) -> None:
    """The catalogue is over a megabyte for a few hundred templates; compressed it
    is a tenth of that, which is the difference on mobile data."""
    manifest = _manifest()
    manifest["styles"] = [
        {
            "id": f"t{n}",
            "name": f"Template {n}",
            "prompt": "word " * 200,
            "assets": {
                "reference": _asset(f"assets/h{n:02d}/r.jpg"),
                "card": _asset(f"assets/h{n:02d}/c.webp"),
            },
        }
        for n in range(30)
    ]
    app.state.template_catalogue = TemplateCatalogue(FakeStore(manifest))
    headers = await _attest_device(client, "templates-device-gzip")

    packed = await client.get(
        "/v1/templates/catalog", headers={**headers, "Accept-Encoding": "gzip"}
    )
    assert packed.status_code == 200
    assert packed.headers["content-encoding"] == "gzip"
    assert packed.headers["vary"] == "Accept-Encoding"
    assert len(packed.json()["styles"]) == 30  # the client library unpacks it

    plain = await client.get(
        "/v1/templates/catalog", headers={**headers, "Accept-Encoding": "identity"}
    )
    assert "content-encoding" not in plain.headers
    assert plain.json() == packed.json()
    assert packed.num_bytes_downloaded < plain.num_bytes_downloaded / 5  # bytes on the wire


@pytest.mark.asyncio
async def test_signing_a_whole_shelf_runs_side_by_side_not_one_after_another() -> None:
    """Signing is a network call; a shelf of ~50 pictures signed in turn took six
    seconds on the first request after a deploy."""
    import time

    class SlowStore(FakeStore):
        def sign(self, path: str, ttl: timedelta) -> str:
            time.sleep(0.05)  # one IAM round trip
            return super().sign(path, ttl)

    manifest = _manifest()
    manifest["styles"] = [
        {
            "id": f"t{n}",
            "assets": {
                "reference": _asset(f"assets/h{n:02d}/r.jpg"),
                "card": _asset(f"assets/h{n:02d}/c.webp"),
            },
        }
        for n in range(20)
    ]
    store = SlowStore(manifest)
    started = time.monotonic()
    result = await TemplateCatalogue(store).catalogue()
    elapsed = time.monotonic() - started
    # 40 pictures at 50 ms each is 2 s in turn.
    assert elapsed < 1.0, elapsed
    assert len(store.signed) == 40
    assert all(
        "url" in s["assets"]["reference"] and "url" in s["assets"]["card"] for s in result["styles"]
    )


@pytest.mark.asyncio
async def test_the_same_picture_is_signed_once_however_often_it_is_used() -> None:
    manifest = _manifest()
    shared = _asset("assets/aa/shared.jpg")
    manifest["styles"] = [
        {"id": "a", "assets": {"reference": shared, "card": shared}},
        {"id": "b", "assets": {"reference": shared}},
    ]
    store = FakeStore(manifest)
    await TemplateCatalogue(store).catalogue()
    assert store.signed == ["assets/aa/shared.jpg"]


@pytest.mark.asyncio
async def test_a_bucket_is_warmed_at_startup_and_a_broken_one_does_not_stop_the_app() -> None:
    """The first request on a fresh instance should not pay for setup."""
    import types

    from app.main import _warm_templates
    from app.services.templates import catalogue_for

    store = FakeStore(_manifest())
    state = types.SimpleNamespace(template_store=store)
    app = types.SimpleNamespace(state=state)
    settings = types.SimpleNamespace(templates_bucket="b", templates_url_ttl_seconds=600)
    await _warm_templates(app, settings)  # type: ignore[arg-type]
    assert store.reads == 1 and store.signed  # read and signed before any request
    catalogue = catalogue_for(state, "b", 600)
    assert catalogue is state.template_catalogue
    before = store.reads
    await catalogue.catalogue()  # now served from memory
    assert store.reads == before

    broken = FakeStore(_manifest())
    broken.fail_reads = True
    bad_app = types.SimpleNamespace(state=types.SimpleNamespace(template_store=broken))
    await _warm_templates(bad_app, settings)  # type: ignore[arg-type]  # must not raise


def test_no_bucket_means_no_catalogue() -> None:
    import types

    from app.services.templates import catalogue_for

    assert catalogue_for(types.SimpleNamespace(), None, 600) is None


@pytest.mark.asyncio
async def test_preview_links_are_signed_once_then_remembered_until_they_are_old() -> None:
    from app.services.templates import PreviewLinks

    clock = Clock()
    store = FakeStore(_manifest())
    previews = PreviewLinks(store, clock=clock)
    first = await previews.links(["assets/a/x.jpg", "assets/b/y.jpg", "catalog.json"])
    assert set(first) == {"assets/a/x.jpg", "assets/b/y.jpg"}  # an unsafe path is never signed
    assert len(store.signed) == 2
    await previews.links(["assets/a/x.jpg"])
    assert len(store.signed) == 2
    clock.now += PreviewLinks.KEEP_SECONDS + 1
    await previews.links(["assets/a/x.jpg"])
    assert len(store.signed) == 3


def test_link_signing_shares_one_connection_pool(monkeypatch: pytest.MonkeyPatch) -> None:
    """Signing 500 pictures used to open a new TLS connection to IAM for every
    one; the pooled signer sends them all through one session."""
    import requests
    from google.cloud.storage import _signing

    from app.services import templates as templates_module

    original = _signing._sign_message
    sessions: set[int] = set()

    def fake_request(
        self: requests.Session, method: str, url: str, **_kw: Any
    ) -> requests.Response:
        sessions.add(id(self))
        assert method == "POST" and url.endswith("/serviceAccounts/sa@x.iam:signBlob?alt=json")
        response = requests.Response()
        response.status_code = 200
        response._content = b'{"signedBlob": "c2ln"}'
        return response

    monkeypatch.setattr(requests.Session, "request", fake_request)
    try:
        templates_module._install_pooled_signer()
        assert _signing._sign_message("one", "token", "sa@x.iam") == "c2ln"
        assert _signing._sign_message(b"two", "token", "sa@x.iam") == "c2ln"
    finally:
        _signing._sign_message = original
    assert len(sessions) == 1
