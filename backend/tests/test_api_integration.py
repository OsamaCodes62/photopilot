"""The HTTP surface, end to end.

The four other test modules exercise services and pure functions in
isolation, which is where plan/08's testing philosophy says the automated
suite should concentrate — but a router that imports the wrong name, wires a
dependency with the wrong signature, or forgets to unpack a return value
fails exactly here and nowhere else, and none of the isolated tests would
have caught it. (They didn't: fixing that class of bug against a running
`uv run uvicorn` instance is what motivated this file.) This suite walks the
same path a device does — attest, upload, create a project, generate, poll,
export — through the real FastAPI app and a real (SQLite) database, with the
mock provider standing in for Gemini.
"""

from __future__ import annotations

import io

import httpx
from PIL import Image

from app.config import Settings, get_settings
from app.db.base import Base, create_session_factory
from app.db.models import Edit
from app.main import create_app
from tests.conftest import CI_FREE_CREDITS, STANDARD_EDIT_COST


async def _attest(client: httpx.AsyncClient) -> dict[str, str]:
    challenge = (await client.get("/v1/auth/challenge")).json()
    response = await client.post(
        "/v1/auth/attest",
        json={
            "platform": "ios",
            "attestation": "fake-attestation",
            "key_id": "test-key",
            "challenge_id": challenge["challenge_id"],
        },
    )
    assert response.status_code == 200, response.text
    token = response.json()["token"]
    return {"Authorization": f"Bearer {token}"}


def _jpeg_bytes(width: int = 800, height: int = 600) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (50, 90, 130)).save(buffer, format="JPEG")
    return buffer.getvalue()


async def _upload_committed_asset(
    client: httpx.AsyncClient, headers: dict[str, str], *, width: int = 800, height: int = 600
) -> str:
    data = _jpeg_bytes(width, height)
    created = (
        await client.post(
            "/v1/assets",
            json={
                "mime_type": "image/jpeg",
                "byte_size": len(data),
                "width": width,
                "height": height,
            },
            headers=headers,
        )
    ).json()
    put = await client.put(created["upload_url"], content=data)
    assert put.status_code == 200, put.text
    committed = await client.post(f"/v1/assets/{created['asset_id']}/commit", headers=headers)
    assert committed.status_code == 200, committed.text
    return str(created["asset_id"])


async def _create_project(
    client: httpx.AsyncClient, headers: dict[str, str], asset_id: str
) -> dict:
    response = await client.post(
        "/v1/projects", json={"asset_id": asset_id, "title": "Test"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _run_edit_to_completion(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    project_id: str,
    source_version_id: str,
    *,
    key: str,
) -> dict:
    accepted = await client.post(
        f"/v1/projects/{project_id}/edits",
        json={"source_version_id": source_version_id, "prompt": "make it golden hour"},
        headers={**headers, "Idempotency-Key": key},
    )
    assert accepted.status_code == 202, accepted.text
    edit_id = accepted.json()["edit_id"]

    for _ in range(50):
        status = (await client.get(f"/v1/edits/{edit_id}", headers=headers)).json()
        if status["status"] in ("succeeded", "failed"):
            return status
    raise AssertionError("edit did not reach a terminal state")


async def test_health_ok(client: httpx.AsyncClient) -> None:
    response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


async def test_health_ready_reports_database_and_storage_ok(client: httpx.AsyncClient) -> None:
    response = await client.get("/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert body["checks"] == {"database": True, "storage": True}


async def test_me_requires_authentication(client: httpx.AsyncClient) -> None:
    response = await client.get("/v1/me")
    assert response.status_code == 401
    assert response.json()["error"]["category"] == "unauthorized"


async def test_golden_path_attest_upload_generate_poll_export(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)

    me_before = (await client.get("/v1/me", headers=headers)).json()
    assert me_before["credits"] == CI_FREE_CREDITS
    assert me_before["plan"] == "free"

    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    assert len(project["versions"]) == 1
    original = project["versions"][0]
    assert original["kind"] == "original"

    status = await _run_edit_to_completion(
        client, headers, project["id"], original["id"], key="golden-path"
    )
    assert status["status"] == "succeeded"
    assert status["stage"] == 2
    assert status["version"] is not None
    assert status["version"]["kind"] == "ai_edit"
    assert status["credits_remaining"] == CI_FREE_CREDITS - STANDARD_EDIT_COST

    me_after = (await client.get("/v1/me", headers=headers)).json()
    assert me_after["credits"] == CI_FREE_CREDITS - STANDARD_EDIT_COST

    fetched_project = (await client.get(f"/v1/projects/{project['id']}", headers=headers)).json()
    assert len(fetched_project["versions"]) == 2

    listed = (await client.get("/v1/projects", headers=headers)).json()
    assert any(p["id"] == project["id"] for p in listed["projects"])

    export = await client.get(f"/v1/versions/{original['id']}/export", headers=headers)
    assert export.status_code == 200
    body = export.json()
    assert body["watermarked"] is True  # free tier, per §8.2


async def test_user_can_report_an_owned_generated_result_in_app(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    result = await _run_edit_to_completion(
        client, headers, project["id"], project["versions"][0]["id"], key="reportable-result"
    )
    version = result["version"]
    assert version is not None

    report = await client.post(
        "/v1/reports",
        json={"version_id": version["id"], "category": "offensive"},
        headers=headers,
    )
    assert report.status_code == 204, report.text

    # A repeat report does not create a second moderation record or surface a
    # confusing error to the person who made the report.
    repeat = await client.post(
        "/v1/reports",
        json={"version_id": version["id"], "category": "offensive"},
        headers=headers,
    )
    assert repeat.status_code == 204, repeat.text


async def test_asset_declared_too_large_is_rejected_before_upload(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    response = await client.post(
        "/v1/assets",
        json={
            "mime_type": "image/jpeg",
            "byte_size": 13 * 1024 * 1024,
            "width": 100,
            "height": 100,
        },
        headers=headers,
    )
    assert response.status_code == 413


async def test_edit_without_idempotency_key_header_is_rejected(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original = project["versions"][0]

    response = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": original["id"], "prompt": "hello"},
        headers=headers,
    )
    assert response.status_code == 400
    assert response.json()["error"]["category"] == "invalid_request"


async def test_repeated_idempotency_key_debits_exactly_once(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original = project["versions"][0]

    first = await _run_edit_to_completion(
        client, headers, project["id"], original["id"], key="dup-key"
    )
    second_accept = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": original["id"], "prompt": "make it golden hour"},
        headers={**headers, "Idempotency-Key": "dup-key"},
    )
    assert second_accept.status_code == 202
    assert second_accept.json()["edit_id"] == first["edit_id"]

    me = (await client.get("/v1/me", headers=headers)).json()
    # only the first attempt actually debited
    assert me["credits"] == CI_FREE_CREDITS - STANDARD_EDIT_COST


async def test_credits_are_exhausted_after_the_free_allowance_and_return_402(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original_id = project["versions"][0]["id"]

    for i in range(8):
        result = await _run_edit_to_completion(
            client, headers, project["id"], original_id, key=f"burn-{i}"
        )
        assert result["status"] == "succeeded", result

    me = (await client.get("/v1/me", headers=headers)).json()
    assert me["credits"] == 0

    ninth = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": original_id, "prompt": "one more"},
        headers={**headers, "Idempotency-Key": "burn-8"},
    )
    assert ninth.status_code == 402
    assert ninth.json()["error"]["category"] == "no_credits"


async def test_truncate_soft_deletes_versions_after_the_given_one(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original_id = project["versions"][0]["id"]

    await _run_edit_to_completion(client, headers, project["id"], original_id, key="v1")

    truncated = await client.post(
        f"/v1/projects/{project['id']}/versions/{original_id}/truncate", headers=headers
    )
    assert truncated.status_code == 200
    assert len(truncated.json()["versions"]) == 1
    assert truncated.json()["versions"][0]["id"] == original_id


async def test_delete_version_removes_it_from_the_project_and_frees_storage(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original_id = project["versions"][0]["id"]

    result = await _run_edit_to_completion(
        client, headers, project["id"], original_id, key="to-delete"
    )
    edited_id = result["version"]["id"]

    deleted = await client.delete(
        f"/v1/projects/{project['id']}/versions/{edited_id}", headers=headers
    )
    assert deleted.status_code == 200, deleted.text
    assert [v["id"] for v in deleted.json()["versions"]] == [original_id]

    refetched = (await client.get(f"/v1/projects/{project['id']}", headers=headers)).json()
    assert [v["id"] for v in refetched["versions"]] == [original_id]


async def test_delete_version_rejects_the_original(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original_id = project["versions"][0]["id"]

    response = await client.delete(
        f"/v1/projects/{project['id']}/versions/{original_id}", headers=headers
    )
    assert response.status_code == 400
    assert response.json()["error"]["category"] == "invalid_request"


async def test_delete_project_hides_it_from_list_and_get(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)

    deleted = await client.delete(f"/v1/projects/{project['id']}", headers=headers)
    assert deleted.status_code == 204, deleted.text

    listed = (await client.get("/v1/projects", headers=headers)).json()
    assert all(p["id"] != project["id"] for p in listed["projects"])

    fetched = await client.get(f"/v1/projects/{project['id']}", headers=headers)
    assert fetched.status_code == 404


async def test_device_rate_limit_returns_429_once_the_per_minute_bucket_is_empty(
    settings: Settings,
) -> None:
    """§7.1 row 3 and the M2 definition of done: "7th request/minute -> 429".
    Nothing else in this module exercises the limiter's actual wiring, and
    every other test relies on the shared `client` fixture's deliberately
    generous rate limits — so this test builds its own tightly-configured
    app rather than reusing that fixture."""
    tight = settings.model_copy(update={"device_rpm": 2, "device_rph": 100})
    get_settings.cache_clear()
    application = create_app(tight)
    async with application.state.services.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    transport = httpx.ASGITransport(app=application)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            headers = await _attest(client)
            payload = {"mime_type": "image/jpeg", "byte_size": 1000, "width": 10, "height": 10}
            first = await client.post("/v1/assets", json=payload, headers=headers)
            second = await client.post("/v1/assets", json=payload, headers=headers)
            third = await client.post("/v1/assets", json=payload, headers=headers)
    finally:
        await application.state.services.engine.dispose()

    assert first.status_code == 201
    assert second.status_code == 201
    assert third.status_code == 429
    assert third.json()["error"]["category"] == "rate_limited"


# --- reference photographs ------------------------------------------------
#
# "Make it look like this": extra committed assets attached to an edit and
# handed to the model as additional image slots. The rules worth pinning are
# ownership (an asset id is client input), commitment (an uncommitted row has
# no bytes behind it), and that the ids actually survive onto the job row —
# the background task re-reads the Edit and would otherwise drop them.


async def test_edit_accepts_committed_reference_assets_owned_by_the_device(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]
    reference_id = await _upload_committed_asset(client, headers, width=512, height=512)

    accepted = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "match this lighting",
            "reference_asset_ids": [reference_id],
        },
        headers={**headers, "Idempotency-Key": "ref-ok"},
    )
    assert accepted.status_code == 202, accepted.text


async def test_edit_rejects_a_reference_asset_owned_by_another_device(
    client: httpx.AsyncClient,
) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    # A genuinely different device: `_attest` pins `key_id` to one value, so
    # calling it twice would hand back the SAME device and prove nothing.
    challenge = (await client.get("/v1/auth/challenge")).json()
    other = await client.post(
        "/v1/auth/attest",
        json={
            "platform": "ios",
            "attestation": "fake-attestation",
            "key_id": "other-device-key",
            "challenge_id": challenge["challenge_id"],
        },
    )
    assert other.status_code == 200, other.text
    other_headers = {"Authorization": f"Bearer {other.json()['token']}"}
    stolen = await _upload_committed_asset(client, other_headers)

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "match this",
            "reference_asset_ids": [stolen],
        },
        headers={**headers, "Idempotency-Key": "ref-stolen"},
    )
    assert rejected.status_code == 400, rejected.text


async def test_edit_rejects_an_uncommitted_reference_asset(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    # Registered but never committed — no bytes exist behind this id yet.
    created = (
        await client.post(
            "/v1/assets",
            json={
                "mime_type": "image/jpeg",
                "byte_size": 1024,
                "width": 100,
                "height": 100,
            },
            headers=headers,
        )
    ).json()

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "match this",
            "reference_asset_ids": [created["asset_id"]],
        },
        headers={**headers, "Idempotency-Key": "ref-uncommitted"},
    )
    assert rejected.status_code == 400, rejected.text


async def test_edit_rejects_more_reference_assets_than_the_cap(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "match these",
            "reference_asset_ids": ["a", "b", "c", "d"],
        },
        headers={**headers, "Idempotency-Key": "ref-too-many"},
    )
    # 400, not FastAPI's own 422 — this app maps request validation into its
    # `invalid_request` envelope so clients have one error shape to read.
    assert rejected.status_code == 400, rejected.text


# --- reference roles ----------------------------------------------------------
#
# `reference_role: "scene"` says the first reference is the picture being
# changed (a Character swap template), not guidance. It needs a reference to
# be a scene at all, cannot take a mask (the mask is painted on the source,
# which a scene request is not editing), and has to survive onto the job row —
# the background task builds the prompt from the Edit, not from the request.


async def test_edit_records_a_scene_reference_role(client: httpx.AsyncClient, app) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]
    scene_id = await _upload_committed_asset(client, headers, width=512, height=512)

    accepted = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "Replace the character in image 2 with image 1",
            "reference_asset_ids": [scene_id],
            "reference_role": "scene",
        },
        headers={**headers, "Idempotency-Key": "scene-ok"},
    )
    assert accepted.status_code == 202, accepted.text

    factory = create_session_factory(app.state.services.engine)
    async with factory() as session:
        edit = await session.get(Edit, accepted.json()["edit_id"])
        assert edit is not None
        assert edit.reference_role == "scene"
        assert edit.reference_asset_ids == [scene_id]


async def test_edit_defaults_to_the_style_reference_role(client: httpx.AsyncClient, app) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    accepted = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": source["id"], "prompt": "warmer"},
        headers={**headers, "Idempotency-Key": "style-default"},
    )
    assert accepted.status_code == 202, accepted.text
    factory = create_session_factory(app.state.services.engine)
    async with factory() as session:
        edit = await session.get(Edit, accepted.json()["edit_id"])
        assert edit is not None and edit.reference_role == "style"


async def test_scene_role_without_a_reference_is_rejected(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": source["id"], "prompt": "swap", "reference_role": "scene"},
        headers={**headers, "Idempotency-Key": "scene-no-ref"},
    )
    assert rejected.status_code == 400, rejected.text


async def test_scene_role_with_a_mask_is_rejected(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]
    scene_id = await _upload_committed_asset(client, headers, width=512, height=512)

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "swap",
            "reference_asset_ids": [scene_id],
            "reference_role": "scene",
            "mask": {
                "strokes": [{"pts": [[0.4, 0.4], [0.6, 0.6]], "r": 0.1}],
                "transform": {"offsetX": 0, "offsetY": 0, "scale": 1},
            },
        },
        headers={**headers, "Idempotency-Key": "scene-mask"},
    )
    assert rejected.status_code == 400, rejected.text


async def test_edit_records_a_couple_reference_role(client: httpx.AsyncClient, app) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]
    reference_id = await _upload_committed_asset(client, headers, width=512, height=512)
    partner_id = await _upload_committed_asset(client, headers, width=512, height=512)

    accepted = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": source["id"],
            "prompt": "Recreate image 2 with image 1 and image 3 as the couple",
            "reference_asset_ids": [reference_id, partner_id],
            "reference_role": "couple",
        },
        headers={**headers, "Idempotency-Key": "couple-ok"},
    )
    assert accepted.status_code == 202, accepted.text
    factory = create_session_factory(app.state.services.engine)
    async with factory() as session:
        edit = await session.get(Edit, accepted.json()["edit_id"])
        assert edit is not None
        assert edit.reference_role == "couple"
        assert edit.reference_asset_ids == [reference_id, partner_id]  # reference first


async def test_couple_role_needs_both_references_and_no_mask(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]
    one = await _upload_committed_asset(client, headers, width=512, height=512)
    two = await _upload_committed_asset(client, headers, width=512, height=512)
    url = f"/v1/projects/{project['id']}/edits"
    base = {"source_version_id": source["id"], "prompt": "couple", "reference_role": "couple"}

    none = await client.post(url, json=base, headers={**headers, "Idempotency-Key": "couple-0"})
    assert none.status_code == 400, none.text
    only_one = await client.post(
        url,
        json={**base, "reference_asset_ids": [one]},
        headers={**headers, "Idempotency-Key": "couple-1"},
    )
    assert only_one.status_code == 400, only_one.text
    masked = await client.post(
        url,
        json={
            **base,
            "reference_asset_ids": [one, two],
            "mask": {
                "strokes": [{"pts": [[0.4, 0.4], [0.6, 0.6]], "r": 0.1}],
                "transform": {"offsetX": 0, "offsetY": 0, "scale": 1},
            },
        },
        headers={**headers, "Idempotency-Key": "couple-mask"},
    )
    assert masked.status_code == 400, masked.text


async def test_unknown_reference_role_is_rejected(client: httpx.AsyncClient) -> None:
    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    source = project["versions"][0]

    rejected = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={"source_version_id": source["id"], "prompt": "x", "reference_role": "subject"},
        headers={**headers, "Idempotency-Key": "role-unknown"},
    )
    assert rejected.status_code == 400, rejected.text


async def test_a_purged_upload_cannot_be_reused(client: httpx.AsyncClient, app) -> None:
    """Retention keeps the row but the photograph is gone: the upload can no
    longer start a project, be attached as a reference, or be re-committed —
    each is a clean 400, not a failure halfway through a job."""
    from datetime import UTC, datetime

    from app.db.models import Asset

    headers = await _attest(client)
    project = await _create_project(client, headers, await _upload_committed_asset(client, headers))
    source_asset = await _upload_committed_asset(client, headers)
    reference = await _upload_committed_asset(client, headers)
    async with app.state.services.session_factory() as session:
        for asset_id in (source_asset, reference):
            asset = await session.get(Asset, asset_id)
            assert asset is not None
            asset.objects_purged_at = datetime.now(UTC)
        await session.commit()

    new_project = await client.post(
        "/v1/projects", json={"asset_id": source_asset, "title": "Late"}, headers=headers
    )
    assert new_project.status_code == 400, new_project.text

    edit = await client.post(
        f"/v1/projects/{project['id']}/edits",
        json={
            "source_version_id": project["versions"][0]["id"],
            "prompt": "match this",
            "reference_asset_ids": [reference],
        },
        headers={**headers, "Idempotency-Key": "ref-purged"},
    )
    assert edit.status_code == 400, edit.text

    recommit = await client.post(f"/v1/assets/{reference}/commit", headers=headers)
    assert recommit.status_code == 400, recommit.text


async def test_attest_records_reported_hardware_and_accepts_older_builds(
    client: httpx.AsyncClient, app
) -> None:
    from app.db.models import Device

    async def attest(body_extra: dict, key_id: str) -> str:
        challenge = (await client.get("/v1/auth/challenge")).json()
        response = await client.post(
            "/v1/auth/attest",
            json={
                "platform": "ios",
                "attestation": "fake-attestation",
                "key_id": key_id,
                "challenge_id": challenge["challenge_id"],
                **body_extra,
            },
        )
        assert response.status_code == 200, response.text
        return str(response.json()["device_id"])

    simulator_id = await attest(
        {"device": {"is_simulator": True, "model": "iPhone 16 Pro", "os_version": "18.4"}},
        "sim-key",
    )
    legacy_id = await attest({}, "legacy-key")  # a build without the field

    async with app.state.services.session_factory() as session:
        simulator = await session.get(Device, simulator_id)
        legacy = await session.get(Device, legacy_id)
        assert simulator is not None and legacy is not None
        assert (simulator.is_simulator, simulator.model, simulator.os_version) == (
            True,
            "iPhone 16 Pro",
            "18.4",
        )
        assert legacy.is_simulator is None
