"""The operator admin API: authentication, credit adjustments, tags, audit."""

from __future__ import annotations

import httpx
import pytest
import pytest_asyncio
from pydantic import SecretStr, ValidationError
from sqlalchemy import select

from app.config import Settings, get_settings
from app.db.base import Base
from app.db.models import (
    AdminAuditEvent,
    AdminTag,
    CreditLedger,
    Device,
    LedgerReason,
    User,
    Version,
)
from app.ids import new_id
from app.main import create_app
from app.services import credits

TOKEN = "t" * 40
HEADERS = {"Authorization": f"Bearer {TOKEN}", "X-Admin-Actor": "ops-admin"}


@pytest_asyncio.fixture
async def admin_app(settings: Settings):
    get_settings.cache_clear()
    application = create_app(settings.model_copy(update={"admin_api_token": SecretStr(TOKEN)}))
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


async def _seed(admin_app, *, balance: int = 0) -> tuple[str, str]:
    """A device and a signed-in user linked by the sign-in migration pair
    (`services/identity.py` writes both halves)."""
    device_id, user_id = new_id(), new_id()
    async with admin_app.state.services.session_factory() as session:
        session.add(Device(id=device_id, platform="android", attestation_key_id=new_id()))
        session.add(
            User(
                id=user_id,
                provider="google",
                provider_subject=new_id(),
                email="Tester@Example.com",
            )
        )
        await session.flush()
        session.add(
            CreditLedger(
                device_id=device_id,
                delta=0,
                reason=LedgerReason.DEVICE_MIGRATION,
                external_ref=user_id,
                balance_after=0,
            )
        )
        session.add(
            CreditLedger(
                user_id=user_id,
                delta=0,
                reason=LedgerReason.DEVICE_MIGRATION,
                external_ref=device_id,
                balance_after=0,
            )
        )
        if balance:
            session.add(
                CreditLedger(
                    user_id=user_id,
                    delta=balance,
                    reason=LedgerReason.SIGNUP_BONUS,
                    external_ref=user_id,
                    balance_after=balance,
                )
            )
        await session.commit()
    return device_id, user_id


def _adjust(owner_kind: str, owner_id: str, delta: int, **extra):
    return {
        "owner_kind": owner_kind,
        "owner_id": owner_id,
        "delta": delta,
        "note": extra.pop("note", "support ticket 42"),
        "idempotency_key": extra.pop("idempotency_key", new_id()),
        **extra,
    }


async def test_admin_routes_are_absent_without_a_token(client: httpx.AsyncClient) -> None:
    response = await client.get("/v1/admin/tags", headers=HEADERS)
    assert response.status_code == 404


async def test_rejects_wrong_token_and_missing_actor(admin: httpx.AsyncClient) -> None:
    wrong = await admin.get("/v1/admin/tags", headers={**HEADERS, "Authorization": "Bearer nope"})
    assert wrong.status_code == 401
    anonymous = await admin.get("/v1/admin/tags", headers={"Authorization": f"Bearer {TOKEN}"})
    assert anonymous.status_code == 400
    assert "X-Admin-Actor" in anonymous.json()["error"]


async def test_admin_responses_name_their_environment(admin: httpx.AsyncClient) -> None:
    ok = await admin.get("/v1/admin/whoami", headers=HEADERS)
    assert ok.json() == {"environment": "ci", "actor": "ops-admin"}
    assert ok.headers["X-PhotoPilot-Environment"] == "ci"
    refused = await admin.get("/v1/admin/tags", headers={**HEADERS, "Authorization": "Bearer x"})
    assert refused.headers["X-PhotoPilot-Environment"] == "ci"


def test_short_admin_token_refuses_to_boot() -> None:
    with pytest.raises(ValidationError, match="ADMIN_API_TOKEN"):
        Settings(env="ci", admin_api_token=SecretStr("short"))


async def test_adjustment_writes_ledger_and_audit_once(admin, admin_app) -> None:
    _, user_id = await _seed(admin_app, balance=20)
    body = _adjust("user", user_id, 50, idempotency_key="retry-key-0001")

    first = await admin.post("/v1/admin/credits/adjust", json=body, headers=HEADERS)
    assert first.status_code == 200, first.text
    assert first.json() == {
        "ledger_id": first.json()["ledger_id"],
        "delta": 50,
        "balance": 70,
        "replayed": False,
    }

    retried = await admin.post("/v1/admin/credits/adjust", json=body, headers=HEADERS)
    assert retried.json()["replayed"] is True
    assert retried.json()["balance"] == 70

    async with admin_app.state.services.session_factory() as session:
        assert await credits.balance(session, credits.CreditOwner(user_id=user_id)) == 70
        audit = (await session.execute(select(AdminAuditEvent))).scalars().all()
    assert [(a.actor, a.action, a.delta, a.detail) for a in audit] == [
        ("ops-admin", "credit_adjustment", 50, "support ticket 42")
    ]

    reused = await admin.post(
        "/v1/admin/credits/adjust",
        json=_adjust("user", user_id, 5, idempotency_key="retry-key-0001"),
        headers=HEADERS,
    )
    assert reused.status_code == 409


async def test_adjustment_guards(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app, balance=10)
    post = lambda body: admin.post("/v1/admin/credits/adjust", json=body, headers=HEADERS)  # noqa: E731

    negative = await post(_adjust("user", user_id, -11))
    assert negative.status_code == 409
    assert "negative" in negative.json()["error"]

    stale = await post(_adjust("user", user_id, 5, expected_balance=9))
    assert stale.status_code == 409

    too_big = await post(_adjust("device", device_id, 5_001))
    assert too_big.status_code == 400

    missing = await post(_adjust("device", "nobody", 5))
    assert missing.status_code == 404

    removed = await post(_adjust("user", user_id, -10, expected_balance=10))
    assert removed.json()["balance"] == 0


async def test_profile_links_device_and_account(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app, balance=20)
    await admin.post("/v1/admin/credits/adjust", json=_adjust("user", user_id, 30), headers=HEADERS)

    device = (await admin.get(f"/v1/admin/owners/device/{device_id}", headers=HEADERS)).json()
    assert device["platform"] == "android"
    assert device["balance"] == 0
    assert device["linked"] == [{"kind": "user", "id": user_id, "balance": 50, "alias": None}]

    user = (await admin.get(f"/v1/admin/owners/user/{user_id}", headers=HEADERS)).json()
    assert user["email_masked"] == "T***@Example.com"
    assert user["balance"] == 50
    [linked_device] = user["linked"]
    assert (linked_device["kind"], linked_device["id"], linked_device["balance"]) == (
        "device",
        device_id,
        0,
    )
    assert (linked_device["platform"], linked_device["hardware"]) == ("android", "unknown")
    assert user["ledger"][0]["reason"] == "manual_adjustment"
    assert user["ledger"][0]["note"] == "support ticket 42"
    assert user["ledger"][0]["actor"] == "ops-admin"

    found = (await admin.get("/v1/admin/owners?query=tester@example.com", headers=HEADERS)).json()
    assert found["results"] == [{"kind": "user", "id": user_id, "label": "T***@Example.com"}]
    assert (await admin.get("/v1/admin/owners/user/nobody", headers=HEADERS)).status_code == 404


async def test_tags_are_idempotent_listed_audited_and_removable(admin, admin_app) -> None:
    device_id, _ = await _seed(admin_app)
    body = {"owner_kind": "device", "owner_id": device_id, "label": " Tester ", "note": "QA phone"}

    created = await admin.post("/v1/admin/tags", json=body, headers=HEADERS)
    assert created.status_code == 201
    tag = created.json()
    assert tag["label"] == "tester"
    again = await admin.post("/v1/admin/tags", json=body, headers=HEADERS)
    assert again.json()["id"] == tag["id"]

    bad = await admin.post("/v1/admin/tags", json={**body, "label": "no spaces!"}, headers=HEADERS)
    assert bad.status_code == 400

    listed = (await admin.get("/v1/admin/tags", headers=HEADERS)).json()["tags"]
    assert [t["label"] for t in listed] == ["tester"]
    profile = (await admin.get(f"/v1/admin/owners/device/{device_id}", headers=HEADERS)).json()
    assert [t["label"] for t in profile["tags"]] == ["tester"]

    deleted = await admin.delete(f"/v1/admin/tags/{tag['id']}", headers=HEADERS)
    assert deleted.status_code == 200
    assert (await admin.delete(f"/v1/admin/tags/{tag['id']}", headers=HEADERS)).status_code == 404

    async with admin_app.state.services.session_factory() as session:
        actions = (
            await session.execute(select(AdminAuditEvent.action).order_by(AdminAuditEvent.id))
        ).scalars()
        assert list(actions) == ["tag_added", "tag_removed"]
        assert (await session.execute(select(AdminTag))).first() is None


async def test_account_deletion_forgets_operator_tags(session, store, device_id) -> None:
    from app.db.models import OwnerKind
    from app.services import account
    from app.services import admin as admin_service

    owner = admin_service.OwnerRef(OwnerKind.DEVICE, device_id)
    await admin_service.add_tag(session, owner, label="tester", note="Priya's phone", actor="ops")
    await session.commit()

    await account.delete_account(session, store, device_id)
    await session.commit()

    assert (await session.execute(select(AdminTag))).first() is None
    details = (await session.execute(select(AdminAuditEvent.detail))).scalars().all()
    assert details == [None]


async def _anonymous_device(admin_app, *, simulator: bool | None, model: str | None) -> str:
    device_id = new_id()
    async with admin_app.state.services.session_factory() as session:
        session.add(
            Device(
                id=device_id,
                platform="ios",
                attestation_key_id=new_id(),
                is_simulator=simulator,
                model=model,
            )
        )
        await session.commit()
    return device_id


async def test_directory_folds_a_signed_in_device_into_its_account(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app, balance=20)
    async with admin_app.state.services.session_factory() as session:
        device = await session.get(Device, device_id)
        assert device is not None
        device.is_simulator, device.model = False, "iPhone 16 Pro"
        await session.commit()
    anonymous = await _anonymous_device(admin_app, simulator=True, model="iPhone 16 (Simulator)")

    listed = (await admin.get("/v1/admin/directory", headers=HEADERS)).json()
    assert listed["total"] == 2  # the account (with its device folded in) + the anonymous one
    rows = {row["id"]: row for row in listed["owners"]}
    assert device_id not in rows
    account = rows[user_id]
    assert account["kind"] == "user"
    assert account["email"] == "T***@Example.com"
    assert account["platforms"] == ["android"]
    assert account["hardware"] == "device"
    assert account["balance"] == 20
    assert [d["id"] for d in account["devices"]] == [device_id]
    assert account["devices"][0]["model"] == "iPhone 16 Pro"
    assert rows[anonymous]["kind"] == "device"
    assert rows[anonymous]["email"] is None
    assert rows[anonymous]["hardware"] == "simulator"

    accounts = (await admin.get("/v1/admin/directory?kind=user", headers=HEADERS)).json()
    assert [row["id"] for row in accounts["owners"]] == [user_id]
    devices = (await admin.get("/v1/admin/directory?kind=device", headers=HEADERS)).json()
    assert [row["id"] for row in devices["owners"]] == [anonymous]


async def test_directory_searches_filters_sorts_and_pages(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app, balance=20)
    simulator = await _anonymous_device(admin_app, simulator=True, model="iPhone 16 (Simulator)")
    unknown = await _anonymous_device(admin_app, simulator=None, model=None)
    get = lambda qs: admin.get(f"/v1/admin/directory?{qs}", headers=HEADERS)  # noqa: E731
    ids = lambda body: [row["id"] for row in body["owners"]]  # noqa: E731

    assert ids((await get("query=TESTER@example")).json()) == [user_id]
    # An account is found by one of its devices' ids.
    assert ids((await get(f"query={device_id[-6:].lower()}")).json()) == [user_id]
    assert ids((await get("query=simulator")).json()) == [simulator]
    await admin.post(
        "/v1/admin/tags",
        json={"owner_kind": "device", "owner_id": unknown, "label": "vip"},
        headers=HEADERS,
    )
    assert ids((await get("query=vip")).json()) == [unknown]

    assert ids((await get("hardware=simulator")).json()) == [simulator]
    # The seeded account's only device predates the hardware field.
    assert set(ids((await get("hardware=unknown")).json())) == {user_id, unknown}

    richest = (await get("sort=balance&order=desc")).json()["owners"]
    assert richest[0]["id"] == user_id
    first = (await get("sort=balance&order=desc&limit=1&offset=0")).json()
    second = (await get("sort=balance&order=desc&limit=1&offset=1")).json()
    assert first["total"] == second["total"] == 3
    assert ids(first) != ids(second)
    assert (await get("sort=nope")).status_code == 400
    assert (await get("hardware=nope")).status_code == 400


async def test_content_review_shows_prompt_and_streams_only_the_edits_images(
    admin, admin_app
) -> None:
    from app.db.models import Edit, Project, VersionKind
    from app.services.projects import append_version
    from tests.conftest import make_jpeg

    services = admin_app.state.services
    device_id, _ = await _seed(admin_app)
    async with services.session_factory() as session:
        project = Project(id=new_id(), device_id=device_id, source_width=64, source_height=48)
        session.add(project)
        await session.flush()
        source = await append_version(
            session,
            services.store,
            project=project,
            parent=None,
            kind=VersionKind.ORIGINAL,
            label="Original photo",
            image=make_jpeg(64, 48),
            width=64,
            height=48,
        )
        edit = Edit(
            id=new_id(),
            device_id=device_id,
            project_id=project.id,
            source_version_id=source.id,
            idempotency_key=new_id(),
            user_intent="make the sky purple",
            aspect_ratio="4:3",
            image_size="1K",
        )
        session.add(edit)
        await session.commit()
        edit_id, source_id = edit.id, source.id

    content = (await admin.get(f"/v1/admin/edits/{edit_id}", headers=HEADERS)).json()
    assert content["prompt"] == "make the sky purple"
    assert content["images"] == [{"id": source_id, "role": "source", "available": True}]

    image = await admin.get(f"/v1/admin/edits/{edit_id}/images/{source_id}", headers=HEADERS)
    assert image.status_code == 200
    assert image.headers["content-type"] == "image/jpeg"
    assert image.content[:2] == b"\xff\xd8"

    foreign = await admin.get(f"/v1/admin/edits/{edit_id}/images/{new_id()}", headers=HEADERS)
    assert foreign.status_code == 404
    assert (await admin.get(f"/v1/admin/edits/{new_id()}", headers=HEADERS)).status_code == 404

    async with services.session_factory() as session:
        viewed = (
            (
                await session.execute(
                    select(AdminAuditEvent).where(AdminAuditEvent.action == "content_viewed")
                )
            )
            .scalars()
            .all()
        )
        assert [(v.actor, v.owner_id, v.detail) for v in viewed] == [
            ("ops-admin", device_id, f"generation {edit_id}")
        ]
        source_row = await session.get(Version, source_id)
        await services.store.delete(source_row.storage_key)

    gone = await admin.get(f"/v1/admin/edits/{edit_id}/images/{source_id}", headers=HEADERS)
    assert gone.status_code == 410
    assert "no longer stored" in gone.json()["error"]


async def test_alias_rename_is_unique_ignoring_case_and_is_audited(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app)
    put = lambda kind, owner, alias: admin.put(  # noqa: E731
        f"/v1/admin/aliases/{kind}/{owner}", json={"alias": alias}, headers=HEADERS
    )

    named = await put("user", user_id, "  Osama   iPhone ")
    assert named.status_code == 200, named.text
    assert named.json()["alias"] == "Osama iPhone"
    clash = await put("device", device_id, "osama iphone")
    assert clash.status_code == 409
    assert (await put("device", device_id, "!nope")).status_code == 400
    assert (await put("user", user_id, "Osama iPhone")).status_code == 200  # own name again

    profile = (await admin.get(f"/v1/admin/owners/user/{user_id}", headers=HEADERS)).json()
    assert profile["alias"] == "Osama iPhone"
    assert profile["audit"][0]["action"] == "alias_changed"
    found = (await admin.get("/v1/admin/directory?query=osama", headers=HEADERS)).json()
    assert [row["id"] for row in found["owners"]] == [user_id]
    assert found["owners"][0]["alias"] == "Osama iPhone"


async def test_labels_name_a_generations_device_by_its_account(admin, admin_app) -> None:
    device_id, user_id = await _seed(admin_app)
    lonely = await _anonymous_device(admin_app, simulator=True, model=None)
    await admin.put(f"/v1/admin/aliases/user/{user_id}", json={"alias": "QA Lead"}, headers=HEADERS)
    await admin.put(f"/v1/admin/aliases/device/{lonely}", json={"alias": "Sim 1"}, headers=HEADERS)

    labels = (
        await admin.get(f"/v1/admin/labels?device_ids={device_id},{lonely}", headers=HEADERS)
    ).json()["labels"]
    assert labels[device_id] == {
        "owner_kind": "user",
        "owner_id": user_id,
        "alias": "QA Lead",
        "email": "T***@Example.com",
    }
    assert labels[lonely]["owner_kind"] == "device"
    assert labels[lonely]["alias"] == "Sim 1"
