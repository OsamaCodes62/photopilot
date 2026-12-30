"""The admin page's template editing: `/v1/admin/templates*` (plan/19).

Checks that what is saved is exactly what the app accepts, that two editors
cannot silently overwrite each other, that pictures are stored by hash and a
card is made, and that the app-facing catalogue sees an edit straight away."""

from __future__ import annotations

import base64
import copy
import json
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import pytest_asyncio
from pydantic import SecretStr

from app.config import Settings, get_settings
from app.db.base import Base
from app.main import create_app
from app.services import template_admin
from app.services.templates import CatalogueConflictError, StoreForbiddenError, TemplateCatalogue
from tests.conftest import make_jpeg
from tests.test_accounts import _attest_device

TOKEN = "t" * 40
HEADERS = {"Authorization": f"Bearer {TOKEN}", "X-Admin-Actor": "ops-admin"}
CASES: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "shared" / "template-spec-cases.json").read_text()
)
COPY = {k: "" for k in template_admin.COPY_KEYS}


class FakeBucket:
    """The templates bucket in memory, with real generation semantics."""

    def __init__(self) -> None:
        self.catalog: bytes | None = None
        self.generation = 0
        self.assets: dict[str, bytes] = {}
        self.forbid_writes = False
        self.signed_calls: list[str] = []

    async def read_catalog(self) -> bytes:
        assert self.catalog is not None
        return self.catalog

    async def read_catalog_state(self) -> tuple[bytes | None, int]:
        return self.catalog, self.generation

    async def write_catalog(self, data: bytes, expected_generation: int) -> int:
        if self.forbid_writes:
            raise StoreForbiddenError
        if expected_generation != self.generation:
            raise CatalogueConflictError
        self.catalog = data
        self.generation += 1
        return self.generation

    async def put_asset(self, path: str, data: bytes, content_type: str) -> None:
        if self.forbid_writes:
            raise StoreForbiddenError
        self.assets.setdefault(path, data)

    async def asset_exists(self, path: str) -> bool:
        return path in self.assets

    def sign(self, path: str, ttl: timedelta) -> str:
        self.signed_calls.append(path)
        return f"https://signed.example/{path}?ttl={int(ttl.total_seconds())}"


@pytest.fixture
def bucket() -> FakeBucket:
    return FakeBucket()


@pytest_asyncio.fixture
async def admin_app(settings: Settings, bucket: FakeBucket):
    get_settings.cache_clear()
    application = create_app(settings.model_copy(update={"admin_api_token": SecretStr(TOKEN)}))
    application.state.template_store = bucket
    async with application.state.services.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield application
    finally:
        await application.state.services.engine.dispose()


@pytest_asyncio.fixture
async def admin(admin_app):
    transport = httpx.ASGITransport(app=admin_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


async def _upload(
    admin: httpx.AsyncClient, name: str = "Pin Sheet.jpg", size: tuple[int, int] = (900, 1200)
) -> dict[str, Any]:
    response = await admin.post(
        "/v1/admin/templates/assets",
        headers=HEADERS,
        json={"filename": name, "content_base64": _b64(make_jpeg(*size))},
    )
    assert response.status_code == 201, response.text
    return response.json()


PIN = next(c["spec"] for c in CASES["cases"] if c["name"] == "pin sheet")


def _style(assets: dict[str, Any], **over: Any) -> dict[str, Any]:
    style: dict[str, Any] = {
        "id": "pin-sheet",
        "name": "Pin sheet",
        "description": "Your hobbies as enamel pins.",
        "prompt": "Enamel pins",
        "creditCost": 20,
        "pro": False,
        "template": copy.deepcopy(PIN),
        "assets": {
            "reference": {k: assets["reference"][k] for k in ("path", "sha256")},
            "card": {k: assets["card"][k] for k in ("path", "sha256")},
        },
    }
    style.update(over)
    return style


async def _save(
    admin: httpx.AsyncClient, style: dict[str, Any], generation: int, **extra: Any
) -> httpx.Response:
    return await admin.put(
        f"/v1/admin/templates/{style['id']}",
        headers=HEADERS,
        json={"style": style, "expected_generation": generation, **extra},
    )


def _flat(listing: dict[str, Any]) -> list[dict[str, Any]]:
    return [s for c in listing["categories"] for s in c["styles"]]


# ---------------------------------------------------------------- access


@pytest.mark.asyncio
async def test_needs_the_admin_token_and_a_configured_bucket(settings: Settings) -> None:
    get_settings.cache_clear()
    app = create_app(settings.model_copy(update={"admin_api_token": SecretStr(TOKEN)}))
    async with app.state.services.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    transport = httpx.ASGITransport(app=app)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as admin:
            assert (await admin.get("/v1/admin/templates")).status_code == 401
            assert (await admin.get("/v1/admin/templates/vocabulary")).status_code == 401
            unconfigured = await admin.get("/v1/admin/templates", headers=HEADERS)
            assert unconfigured.status_code == 503
            assert "PHOTOPILOT_TEMPLATES_BUCKET" in unconfigured.json()["error"]
    finally:
        await app.state.services.engine.dispose()


@pytest.mark.asyncio
async def test_the_vocabulary_is_served_for_the_editor_to_build_from(
    admin: httpx.AsyncClient,
) -> None:
    body = (await admin.get("/v1/admin/templates/vocabulary", headers=HEADERS)).json()
    assert [s["kind"] for s in body["segments"]] == ["text", "image", "blank", "list", "optional"]
    assert [i["kind"] for i in body["inputs"]] == ["text", "list", "choice"]
    assert "list@1" in body["capabilities"]
    assert body["limits"]["promptMax"] == 5000
    assert body["limits"]["legacyPromptMax"] == 1000
    assert len(body["emptyFieldRules"]) == 3


# ---------------------------------------------------------------- shape rules


@pytest.mark.parametrize(
    "case", [c for c in CASES["cases"] if c["name"].startswith("seed:")], ids=lambda c: c["name"]
)
def test_every_shipped_template_passes_the_shape_rules(case: dict[str, Any]) -> None:
    assert template_admin.template_shape_problems(case["spec"]) == []


def test_shape_rules_reject_what_the_app_could_not_render() -> None:
    def problems(**changes: Any) -> list[str]:
        spec = copy.deepcopy(PIN)
        spec.update(changes)
        return template_admin.template_shape_problems(spec)

    assert problems() == []
    assert any("unknown field" in p for p in problems(surprise=1))
    assert any("ideas must be a list" in p for p in problems(ideas=[]))
    assert any("copy must have exactly" in p for p in problems(copy={"refTitle": ""}))
    assert any(
        "not a known segment" in p
        for p in problems(
            ideas=[{"label": "x", "isTemplate": True, "segments": [{"kind": "hologram"}]}]
        )
    )
    assert any(
        "not a known input" in p
        for p in problems(inputs=[{"kind": "slider", "key": "k", "required": True}])
    )
    assert any(
        "options must be" in p
        for p in problems(inputs=[{"kind": "choice", "key": "k", "required": True}])
    )
    assert any(
        "max must be" in p
        for p in problems(inputs=[{"kind": "list", "key": "k", "required": True}])
    )
    assert any(
        "first idea is the template" in p
        for p in problems(
            ideas=[{"label": "x", "isTemplate": False, "segments": [{"kind": "text", "text": "a"}]}]
        )
    )


# ---------------------------------------------------------------- validate / compose


@pytest.mark.asyncio
async def test_validate_says_what_is_wrong_and_what_the_template_needs(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    good = await admin.post(
        "/v1/admin/templates/validate", headers=HEADERS, json={"style": _style(assets)}
    )
    body = good.json()
    assert body["ok"] is True and body["problems"] == []
    assert set(body["requires"]) == {"blank@1", "list@1", "optional@1"}
    assert 0 < body["worstCasePromptLength"] < body["promptLimit"]

    bad_template = copy.deepcopy(PIN)
    bad_template["inputs"][0]["required"] = True
    bad_template["inputs"][0]["default"] = "x"
    bad = (
        await admin.post(
            "/v1/admin/templates/validate",
            headers=HEADERS,
            json={"style": _style(assets, template=bad_template)},
        )
    ).json()
    assert bad["ok"] is False
    assert any("required text input cannot have a default" in p for p in bad["problems"])


@pytest.mark.asyncio
async def test_compose_previews_the_sentence_for_a_filled_in_form(admin: httpx.AsyncClient) -> None:
    ok = await admin.post(
        "/v1/admin/templates/compose",
        headers=HEADERS,
        json={"template": PIN, "values": {"hobbies": "tennis\ncooking\ncamera", "name": "Janice"}},
    )
    assert ok.json()["text"].endswith("tennis, cooking, camera, a name tag reading Janice.")
    broken = await admin.post(
        "/v1/admin/templates/compose", headers=HEADERS, json={"template": {"ideas": []}}
    )
    assert broken.status_code == 422 and broken.json()["problems"]


# ---------------------------------------------------------------- pictures


@pytest.mark.asyncio
async def test_a_picture_is_stored_by_hash_with_a_card_beside_it(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin, "My  Great_Template!.JPG")
    ref, card = assets["reference"], assets["card"]
    assert ref["path"].startswith("assets/") and ref["path"].endswith("/my-great-template.jpg")
    assert (ref["width"], ref["height"]) == (900, 1200)
    assert card["path"].endswith("/my-great-template.webp") and card["width"] == 450
    assert ref["path"] in bucket.assets and card["path"] in bucket.assets
    assert ref["url"].startswith("https://signed.example/assets/")
    # The same bytes land on the same path: nothing is overwritten.
    again = await _upload(admin, "My  Great_Template!.JPG")
    assert again["reference"]["path"] == ref["path"]


@pytest.mark.asyncio
async def test_a_webp_reference_is_stored_as_a_jpeg_the_edit_api_accepts(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    """The app sends a template's reference back as an input picture and the
    edit API takes JPEG and PNG only, so a WebP reference could never be used."""
    import io

    from PIL import Image

    source = Image.new("RGBA", (900, 1200), (200, 30, 30, 255))
    buffer = io.BytesIO()
    source.save(buffer, format="WEBP")
    response = await admin.post(
        "/v1/admin/templates/assets",
        headers=HEADERS,
        json={"filename": "Scene.webp", "content_base64": _b64(buffer.getvalue())},
    )
    assert response.status_code == 201, response.text
    ref, card = response.json()["reference"], response.json()["card"]
    assert ref["path"].endswith("/scene.jpg") and (ref["width"], ref["height"]) == (900, 1200)
    stored = bucket.assets[ref["path"]]
    assert Image.open(io.BytesIO(stored)).format == "JPEG"
    assert card["path"].endswith("/scene.webp")  # the card Home draws stays WebP


@pytest.mark.asyncio
async def test_pictures_the_app_cannot_use_are_refused(admin: httpx.AsyncClient) -> None:
    async def post(content: str) -> httpx.Response:
        return await admin.post(
            "/v1/admin/templates/assets",
            headers=HEADERS,
            json={"filename": "x.jpg", "content_base64": content},
        )

    assert (await post(_b64(b"not a picture at all"))).status_code == 422
    assert (await post(_b64(make_jpeg(100, 100)))).status_code == 422  # too small
    assert (await post("%%%%not-base64%%%%")).status_code == 400
    huge = await post(_b64(b"\xff\xd8" + b"0" * (template_admin.MAX_IMAGE_BYTES + 1)))
    assert huge.status_code == 413


# ---------------------------------------------------------------- save


@pytest.mark.asyncio
async def test_save_adds_a_template_the_list_then_shows_with_previews(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    first = await _save(admin, _style(assets), 0)
    assert first.status_code == 200, first.text
    assert first.json()["generation"] == 1
    saved = first.json()["style"]
    assert set(saved["requires"]) == {"blank@1", "list@1", "optional@1"}

    listing = (await admin.get("/v1/admin/templates", headers=HEADERS)).json()
    assert listing["generation"] == 1 and [s["id"] for s in _flat(listing)] == ["pin-sheet"]
    assert _flat(listing)[0]["assets"]["card"]["url"].startswith("https://signed.example/")
    assert listing["catalogueId"].startswith("release-")
    assert (
        listing["changes"][-1]["actor"] == "ops-admin"
        and listing["changes"][-1]["action"] == "added"
    )
    # What is stored carries no links; the app gets those per request.
    assert (
        "url"
        not in json.loads(bucket.catalog or b"{}")["categories"][0]["styles"][0]["assets"][
            "reference"
        ]
    )


@pytest.mark.asyncio
async def test_requires_is_worked_out_by_the_server_not_trusted(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    response = await _save(admin, _style(assets, requires=["list@1"]), 0)
    assert set(response.json()["style"]["requires"]) == {"blank@1", "list@1", "optional@1"}


@pytest.mark.asyncio
async def test_a_template_the_app_would_refuse_is_not_saved(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    broken = copy.deepcopy(PIN)
    broken["inputs"][2]["max"] = 0
    response = await _save(admin, _style(assets, template=broken), 0)
    assert response.status_code == 422 and response.json()["problems"]
    assert bucket.catalog is None  # nothing was written


@pytest.mark.asyncio
async def test_a_template_must_point_at_pictures_that_exist(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    style = _style(assets)
    style["assets"]["reference"] = {
        "path": "assets/0123456789abcdef/missing.jpg",
        "sha256": "abcd1234",
    }
    response = await _save(admin, style, 0)
    assert response.status_code == 422
    assert response.json()["problems"] == ["missing picture: assets/0123456789abcdef/missing.jpg"]


@pytest.mark.asyncio
async def test_two_editors_cannot_overwrite_each_other(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    assert (await _save(admin, _style(assets), 0)).status_code == 200
    stale = await _save(admin, _style(assets, name="Changed by the second editor"), 0)
    assert stale.status_code == 409
    assert "Reload" in stale.json()["error"]
    fresh = await _save(admin, _style(assets, name="Changed by the second editor"), 1)
    assert fresh.status_code == 200 and fresh.json()["generation"] == 2


@pytest.mark.asyncio
async def test_positions_and_edits_in_place(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    generation = 0
    for sid in ("a-one", "b-two", "c-three"):
        r = await _save(admin, _style(assets, id=sid, name=sid), generation, position="end")
        generation = r.json()["generation"]

    async def order() -> list[str]:
        return [
            s["id"] for s in _flat((await admin.get("/v1/admin/templates", headers=HEADERS)).json())
        ]

    assert await order() == ["a-one", "b-two", "c-three"]
    r = await _save(admin, _style(assets, id="b-two", name="renamed"), generation)  # keep
    generation = r.json()["generation"]
    assert await order() == ["a-one", "b-two", "c-three"]
    r = await _save(admin, _style(assets, id="d-four", name="d"), generation, position="start")
    generation = r.json()["generation"]
    assert await order() == ["d-four", "a-one", "b-two", "c-three"]
    r = await _save(
        admin, _style(assets, id="c-three", name="promoted"), generation, position="start"
    )
    assert (await order())[0] == "c-three"


@pytest.mark.asyncio
async def test_ids_cannot_collide_across_templates_and_variants(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    assert (await _save(admin, _style(assets), 0)).status_code == 200
    variant = {k: v for k, v in _style(assets, id="pin-sheet-2").items() if k != "template"}
    clash = _style(assets, id="other", variants=[{**variant, "id": "pin-sheet"}])
    response = await _save(admin, clash, 1)
    assert response.status_code == 422
    assert 'duplicate id "pin-sheet"' in response.json()["problems"]


@pytest.mark.asyncio
async def test_the_id_in_the_address_must_match(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    response = await admin.put(
        "/v1/admin/templates/someone-else",
        headers=HEADERS,
        json={"style": _style(assets), "expected_generation": 0},
    )
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_a_bucket_the_backend_cannot_write_says_how_to_fix_it(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    bucket.forbid_writes = True
    response = await _save(admin, _style(assets), 0)
    assert response.status_code == 503
    assert "Storage Object Admin" in response.json()["error"]


# ---------------------------------------------------------------- delete / reorder


@pytest.mark.asyncio
async def test_delete_and_reorder(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    generation = 0
    for sid in ("a-one", "b-two", "c-three"):
        generation = (
            await _save(admin, _style(assets, id=sid, name=sid), generation, position="end")
        ).json()["generation"]

    bad = await admin.put(
        "/v1/admin/templates-order",
        headers=HEADERS,
        json={
            "category_id": "start-here",
            "ids": ["a-one", "b-two"],
            "expected_generation": generation,
        },
    )
    assert bad.status_code == 422
    ok = await admin.put(
        "/v1/admin/templates-order",
        headers=HEADERS,
        json={
            "category_id": "start-here",
            "ids": ["c-three", "a-one", "b-two"],
            "expected_generation": generation,
        },
    )
    generation = ok.json()["generation"]
    ids = [s["id"] for s in _flat((await admin.get("/v1/admin/templates", headers=HEADERS)).json())]
    assert ids == ["c-three", "a-one", "b-two"]

    stale = await admin.delete(
        "/v1/admin/templates/a-one", params={"expected_generation": generation - 1}, headers=HEADERS
    )
    assert stale.status_code == 409
    gone = await admin.delete(
        "/v1/admin/templates/a-one", params={"expected_generation": generation}, headers=HEADERS
    )
    assert gone.status_code == 200
    missing = await admin.delete(
        "/v1/admin/templates/a-one",
        params={"expected_generation": gone.json()["generation"]},
        headers=HEADERS,
    )
    assert missing.status_code == 404


# ---------------------------------------------------------------- the app sees it


@pytest.mark.asyncio
async def test_the_app_sees_an_edit_straight_away(
    admin_app: Any, admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    admin_app.state.template_catalogue = TemplateCatalogue(bucket)
    assets = await _upload(admin)
    await _save(admin, _style(assets), 0)

    transport = httpx.ASGITransport(app=admin_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as device:
        headers = await _attest_device(device, "templates-admin-device")
        seen = (await device.get("/v1/templates/catalog", headers=headers)).json()
        assert [s["id"] for c in seen["categories"] for s in c["styles"]] == ["pin-sheet"]
        await _save(admin, _style(assets, id="second", name="Second"), 1, position="start")
        again = (await device.get("/v1/templates/catalog", headers=headers)).json()
        assert [s["id"] for c in again["categories"] for s in c["styles"]] == [
            "second",
            "pin-sheet",
        ]


# ---------------------------------------------------------------- preview links


async def _five(admin: httpx.AsyncClient) -> tuple[dict[str, Any], int]:
    """Five templates, each with its own picture (sizes differ, so the bytes do)."""
    generation = 0
    last: dict[str, Any] = {}
    for n in range(5):
        last = await _upload(admin, f"pic{n}.jpg", (900 + n * 10, 1200))
        r = await _save(admin, _style(last, id=f"t-{n}", name=f"T{n}"), generation, position="end")
        generation = r.json()["generation"]
    return last, generation


@pytest.mark.asyncio
async def test_the_list_comes_with_links_for_only_the_first_few(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    await _five(admin)
    body = (await admin.get("/v1/admin/templates", headers=HEADERS)).json()
    has_link = [bool(s["assets"]["card"].get("url")) for s in _flat(body)]
    assert has_link == [True, True, True, False, False]  # three by default
    narrow = (await admin.get("/v1/admin/templates", params={"links": 1}, headers=HEADERS)).json()
    assert [bool(s["assets"]["card"].get("url")) for s in _flat(narrow)] == [
        True,
        False,
        False,
        False,
        False,
    ]
    none = (await admin.get("/v1/admin/templates", params={"links": 0}, headers=HEADERS)).json()
    assert not any(s["assets"]["card"].get("url") for s in _flat(none))


@pytest.mark.asyncio
async def test_the_rest_of_the_links_are_asked_for_and_remembered(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets, _ = await _five(admin)
    card, ref = assets["card"]["path"], assets["reference"]["path"]
    first = await admin.post(
        "/v1/admin/templates/links", headers=HEADERS, json={"paths": [card, ref]}
    )
    assert first.status_code == 200, first.text
    assert set(first.json()["links"]) == {card, ref}
    assert first.json()["links"][card].startswith("https://signed.example/assets/")
    signed_once = len(bucket.signed_calls)
    await admin.post("/v1/admin/templates/links", headers=HEADERS, json={"paths": [card, ref]})
    assert len(bucket.signed_calls) == signed_once  # remembered: nothing signed again


@pytest.mark.asyncio
async def test_only_paths_under_assets_can_be_previewed_and_the_batch_is_bounded(
    admin: httpx.AsyncClient,
) -> None:
    bad = await admin.post(
        "/v1/admin/templates/links",
        headers=HEADERS,
        json={"paths": ["catalog.json", "assets/../x"]},
    )
    assert bad.status_code == 422 and bad.json()["problems"]
    many = await admin.post(
        "/v1/admin/templates/links",
        headers=HEADERS,
        json={"paths": [f"assets/{n:03d}/x.jpg" for n in range(41)]},
    )
    assert many.status_code == 400  # the app's request validation answers 400
    assert (
        await admin.post("/v1/admin/templates/links", headers=HEADERS, json={"paths": []})
    ).status_code == 400
    assert (
        await admin.post("/v1/admin/templates/links", json={"paths": ["assets/a/b.jpg"]})
    ).status_code == 401


# ---------------------------------------------------------------- categories


async def _category(
    admin: httpx.AsyncClient, cid: str, name: str, generation: int, **extra: Any
) -> httpx.Response:
    return await admin.put(
        f"/v1/admin/categories/{cid}",
        headers=HEADERS,
        json={
            "category": {"id": cid, "name": name, "layout": "scroller"},
            "expected_generation": generation,
            **extra,
        },
    )


async def _shelf(admin: httpx.AsyncClient) -> dict[str, list[str]]:
    body = (await admin.get("/v1/admin/templates", headers=HEADERS)).json()
    return {c["id"]: [s["id"] for s in c["styles"]] for c in body["categories"]}


@pytest.mark.asyncio
async def test_a_flat_catalogue_reads_as_one_category(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    saved = (await _save(admin, _style(assets), 0)).json()["style"]
    bucket.catalog = json.dumps(
        {"schemaVersion": 1, "catalogueId": "x", "styles": [saved]}
    ).encode()
    body = (await admin.get("/v1/admin/templates", headers=HEADERS)).json()
    assert [(c["id"], c["name"], [s["id"] for s in c["styles"]]) for c in body["categories"]] == [
        ("start-here", "Start here", ["pin-sheet"])
    ]


@pytest.mark.asyncio
async def test_categories_hold_templates_and_templates_move_between_them(
    admin: httpx.AsyncClient,
) -> None:
    assets = await _upload(admin)
    g = (await _category(admin, "birthdays", "Birthdays", 0)).json()["generation"]
    g = (await _category(admin, "pets", "Pets", g)).json()["generation"]
    g = (
        await _save(admin, _style(assets, id="cake", name="Cake"), g, category_id="birthdays")
    ).json()["generation"]
    g = (await _save(admin, _style(assets, id="dog", name="Dog"), g, category_id="pets")).json()[
        "generation"
    ]
    assert await _shelf(admin) == {"birthdays": ["cake"], "pets": ["dog"]}

    # Editing without naming a category leaves it where it is; naming one moves it.
    g = (await _save(admin, _style(assets, id="dog", name="Good dog"), g)).json()["generation"]
    assert await _shelf(admin) == {"birthdays": ["cake"], "pets": ["dog"]}
    moved = await _save(
        admin, _style(assets, id="dog", name="Good dog"), g, category_id="birthdays"
    )
    assert moved.status_code == 200
    assert await _shelf(admin) == {"birthdays": ["cake", "dog"][::-1], "pets": []}


@pytest.mark.asyncio
async def test_a_template_needs_a_category_that_exists(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    r = await _save(admin, _style(assets), 0, category_id="nowhere")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_category_rules_rename_reorder_and_delete(admin: httpx.AsyncClient) -> None:
    assets = await _upload(admin)
    g = (await _category(admin, "one", "One", 0)).json()["generation"]
    g = (await _category(admin, "two", "Two", g)).json()["generation"]
    g = (await _category(admin, "one", "Uno", g)).json()["generation"]  # rename, keeps place
    body = (await admin.get("/v1/admin/templates", headers=HEADERS)).json()
    assert [(c["id"], c["name"]) for c in body["categories"]] == [("one", "Uno"), ("two", "Two")]

    bad = await _category(admin, "Bad Id", "x", g)
    assert bad.status_code == 422
    badlayout = await admin.put(
        "/v1/admin/categories/one",
        headers=HEADERS,
        json={"category": {"id": "one", "name": "x", "layout": "zigzag"}, "expected_generation": g},
    )
    assert badlayout.status_code == 422

    order = await admin.put(
        "/v1/admin/categories-order",
        headers=HEADERS,
        json={"ids": ["two", "one"], "expected_generation": g},
    )
    g = order.json()["generation"]
    assert list(await _shelf(admin)) == ["two", "one"]
    short = await admin.put(
        "/v1/admin/categories-order",
        headers=HEADERS,
        json={"ids": ["two"], "expected_generation": g},
    )
    assert short.status_code == 422

    g = (await _save(admin, _style(assets), g, category_id="two")).json()["generation"]
    full = await admin.delete(
        "/v1/admin/categories/two", params={"expected_generation": g}, headers=HEADERS
    )
    assert full.status_code == 422 and "template" in full.json()["error"]
    empty = await admin.delete(
        "/v1/admin/categories/one", params={"expected_generation": g}, headers=HEADERS
    )
    assert empty.status_code == 200
    assert list(await _shelf(admin)) == ["two"]


@pytest.mark.asyncio
async def test_the_app_gets_categories_with_signed_pictures(
    admin_app: Any, admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    admin_app.state.template_catalogue = TemplateCatalogue(bucket)
    assets = await _upload(admin)
    g = (await _category(admin, "pets", "Pets", 0)).json()["generation"]
    await _save(admin, _style(assets), g, category_id="pets")
    transport = httpx.ASGITransport(app=admin_app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as device:
        headers = await _attest_device(device, "templates-admin-device")
        seen = (await device.get("/v1/templates/catalog", headers=headers)).json()
    assert seen["schemaVersion"] == 2
    [category] = seen["categories"]
    assert (category["id"], category["layout"]) == ("pets", "scroller")
    assert category["styles"][0]["assets"]["reference"]["url"].startswith("https://signed.example/")


# ---------------------------------------------------------------- trending


async def _listing(admin: httpx.AsyncClient) -> dict[str, Any]:
    response = await admin.get("/v1/admin/templates", headers=HEADERS)
    assert response.status_code == 200
    return response.json()  # type: ignore[no-any-return]


async def _trending(admin: httpx.AsyncClient, ids: list[str], generation: int) -> httpx.Response:
    return await admin.put(
        "/v1/admin/trending",
        headers=HEADERS,
        json={"ids": ids, "expected_generation": generation},
    )


@pytest.mark.asyncio
async def test_trending_mixes_templates_from_different_categories(
    admin: httpx.AsyncClient,
) -> None:
    assets = await _upload(admin)
    g = (await _category(admin, "birthdays", "Birthdays", 0)).json()["generation"]
    g = (await _category(admin, "pets", "Pets", g)).json()["generation"]
    g = (
        await _save(admin, _style(assets, id="cake", name="Cake"), g, category_id="birthdays")
    ).json()["generation"]
    g = (await _save(admin, _style(assets, id="dog", name="Dog"), g, category_id="pets")).json()[
        "generation"
    ]
    assert (await _listing(admin))["trending"] == []

    saved = await _trending(admin, ["dog", "cake"], g)
    assert saved.status_code == 200, saved.text
    listing = await _listing(admin)
    assert listing["trending"] == ["dog", "cake"]
    # The templates stay in their own categories.
    assert await _shelf(admin) == {"birthdays": ["cake"], "pets": ["dog"]}

    # Stale, unknown, duplicated and over-long picks are refused.
    assert (await _trending(admin, ["cake"], g)).status_code == 409
    g = listing["generation"]
    assert (await _trending(admin, ["nope"], g)).status_code == 422
    assert (await _trending(admin, ["cake", "cake"], g)).status_code == 422
    too_many = [f"t{i}" for i in range(template_admin.MAX_TRENDING + 1)]
    # Over the limit is refused by the request's own validation (400), before any rule runs.
    assert (await _trending(admin, too_many, g)).status_code == 400


@pytest.mark.asyncio
async def test_deleting_a_template_takes_it_out_of_trending(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    g = (await _save(admin, _style(assets, id="cake", name="Cake"), 0)).json()["generation"]
    g = (await _save(admin, _style(assets, id="dog", name="Dog"), g)).json()["generation"]
    g = (await _trending(admin, ["cake", "dog"], g)).json()["generation"]
    removed = await admin.delete(
        f"/v1/admin/templates/cake?expected_generation={g}", headers=HEADERS
    )
    assert removed.status_code == 200
    assert (await _listing(admin))["trending"] == ["dog"]
    # What the app is sent carries the same list.
    assert json.loads(bucket.catalog or b"{}")["trending"] == {"ids": ["dog"]}


@pytest.mark.asyncio
async def test_an_empty_trending_removes_the_row(
    admin: httpx.AsyncClient, bucket: FakeBucket
) -> None:
    assets = await _upload(admin)
    g = (await _save(admin, _style(assets, id="cake", name="Cake"), 0)).json()["generation"]
    g = (await _trending(admin, ["cake"], g)).json()["generation"]
    assert (await _trending(admin, [], g)).status_code == 200
    assert "trending" not in json.loads(bucket.catalog or b"{}")


# ---------------------------------------------------------------- tags


async def _tag_shelf(admin: httpx.AsyncClient) -> tuple[dict[str, Any], int]:
    listing = await _listing(admin)
    return {s["id"]: s.get("tags") for s in _flat(listing)}, listing["generation"]


async def _two_categories(admin: httpx.AsyncClient) -> tuple[dict[str, Any], int]:
    assets = await _upload(admin)
    g = (await _category(admin, "couples", "Couples", 0)).json()["generation"]
    g = (await _category(admin, "vintage", "Vintage", g)).json()["generation"]
    g = (
        await _save(admin, _style(assets, id="pair", name="Pair"), g, category_id="couples")
    ).json()["generation"]
    return assets, g


@pytest.mark.asyncio
async def test_a_template_can_be_tagged_into_other_categories(admin: httpx.AsyncClient) -> None:
    assets, g = await _two_categories(admin)
    saved = await _save(admin, _style(assets, id="pair", name="Pair", tags=["vintage"]), g)
    assert saved.status_code == 200, saved.text
    tags, g = await _tag_shelf(admin)
    assert tags == {"pair": ["vintage"]}
    # It still lives in one category; the tag only adds where it is seen.
    assert await _shelf(admin) == {"couples": ["pair"], "vintage": []}

    # Its own category is never a tag, and an edit that says nothing keeps the tags.
    own = await _save(admin, _style(assets, id="pair", name="Pair", tags=["couples", "vintage"]), g)
    assert own.status_code == 200
    tags, g = await _tag_shelf(admin)
    assert tags == {"pair": ["vintage"]}
    plain = style = _style(assets, id="pair", name="Pair, renamed")
    assert "tags" not in plain
    assert (await _save(admin, style, g)).status_code == 200
    tags, g = await _tag_shelf(admin)
    assert tags == {"pair": ["vintage"]}
    # An empty list clears them.
    assert (await _save(admin, _style(assets, id="pair", tags=[]), g)).status_code == 200
    assert (await _tag_shelf(admin))[0] == {"pair": None}


@pytest.mark.asyncio
async def test_tags_must_name_real_categories_and_be_well_formed(
    admin: httpx.AsyncClient,
) -> None:
    assets, g = await _two_categories(admin)
    nowhere = await _save(admin, _style(assets, id="pair", tags=["nowhere"]), g)
    assert nowhere.status_code == 422 and "nowhere" in str(nowhere.json())
    for bad in (["vintage", "vintage"], "vintage", ["Bad Id"], [f"c{i}" for i in range(9)]):
        assert (await _save(admin, _style(assets, id="pair", tags=bad), g)).status_code == 422


@pytest.mark.asyncio
async def test_moving_a_template_into_a_tagged_category_drops_the_tag(
    admin: httpx.AsyncClient,
) -> None:
    assets, g = await _two_categories(admin)
    g = (await _save(admin, _style(assets, id="pair", tags=["vintage"]), g)).json()["generation"]
    moved = await _save(admin, _style(assets, id="pair"), g, category_id="vintage")
    assert moved.status_code == 200
    assert (await _tag_shelf(admin))[0] == {"pair": None}
    assert await _shelf(admin) == {"couples": [], "vintage": ["pair"]}


@pytest.mark.asyncio
async def test_deleting_a_category_removes_the_tags_that_named_it(
    admin: httpx.AsyncClient,
) -> None:
    assets, g = await _two_categories(admin)
    g = (await _save(admin, _style(assets, id="pair", tags=["vintage"]), g)).json()["generation"]
    gone = await admin.delete(
        f"/v1/admin/categories/vintage?expected_generation={g}", headers=HEADERS
    )
    assert gone.status_code == 200, gone.text
    assert (await _tag_shelf(admin))[0] == {"pair": None}
