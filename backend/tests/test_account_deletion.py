"""`DELETE /v1/me` — account deletion.

plan/07-milestone-3-commercial.md §5.3. Apple rejects an app that creates an
identity with no in-app way to remove it, and an erasure request has a
statutory response window, so the interesting assertions here are not "did it
return 204" but the two §5.3 requirements that are easy to get backwards:

* every stored object is really gone — originals, versions, derivatives,
  export renditions, abandoned uploads;
* credit ledger rows are **anonymised, not deleted**, because financial records
  carry statutory retention.

Plus the failure mode that matters more than either: a deletion that cannot
finish must not report success.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    Asset,
    AttestChallenge,
    CreditLedger,
    Device,
    Edit,
    LedgerReason,
    Project,
    SafetyBlock,
    Version,
    VersionKind,
)
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.services import account, credits
from app.services.projects import append_version
from app.storage.base import ObjectStoreError
from app.storage.keys import all_version_keys, incoming_key
from app.storage.local import LocalObjectStore
from tests.conftest import make_jpeg


async def _populate(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project: Project,
    original: Version,
) -> dict[str, object]:
    """A device with the full shape of a real account: two versions, an
    uncommitted upload, a granted-then-debited ledger, an edit row and a safety
    block."""
    edited = await append_version(
        session,
        store,
        project=project,
        parent=original,
        kind=VersionKind.AI_EDIT,
        label="golden hour",
        image=make_jpeg(project.source_width, project.source_height),
        width=project.source_width,
        height=project.source_height,
    )

    asset_id = new_id()
    asset_key = incoming_key(device_id, asset_id, "jpg")
    await store.put_bytes(asset_key, make_jpeg(20, 20), "image/jpeg")
    session.add(
        Asset(
            id=asset_id,
            device_id=device_id,
            storage_key=asset_key,
            declared_mime_type="image/jpeg",
            declared_byte_size=10,
            declared_width=20,
            declared_height=20,
        )
    )

    # An export rendition, so deletion has to reach the export prefix too.
    export_keys = [
        key for key in all_version_keys(device_id, project.id, edited.id) if "/export/" in key
    ]
    await store.put_bytes(export_keys[0], make_jpeg(30, 30), "image/jpeg")

    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    edit = Edit(
        id=new_id(),
        device_id=device_id,
        project_id=project.id,
        source_version_id=original.id,
        idempotency_key=new_id(),
        user_intent="golden hour",
        aspect_ratio="4:3",
        image_size="2K",
    )
    session.add(edit)
    await session.flush()
    await credits.debit_for_edit(session, device_id, edit.id)
    session.add(SafetyBlock(id=new_id(), device_id=device_id, edit_id=edit.id))
    await session.commit()

    return {
        "edited": edited,
        "asset_key": asset_key,
        "export_key": export_keys[0],
        "edit_id": edit.id,
    }


# ------------------------------------------------------------- the happy path


async def test_every_stored_object_is_gone(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    fixture = await _populate(session, store, settings, device_id, project, original)
    edited = fixture["edited"]
    assert isinstance(edited, Version)

    keys = await account.collect_object_keys(session, device_id)
    present = [key for key in keys if await store.head(key) is not None]
    assert len(present) >= 8, "fixture should have originals, versions, derivatives and an export"

    await account.delete_account(session, store, device_id)
    await session.commit()

    for key in keys:
        assert await store.head(key) is None, f"{key} survived deletion"
    assert await store.head(str(fixture["asset_key"])) is None
    assert await store.head(str(fixture["export_key"])) is None


async def test_every_owned_row_is_gone(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    await _populate(session, store, settings, device_id, project, original)

    summary = await account.delete_account(session, store, device_id)
    await session.commit()

    async def count(model: type, column) -> int:  # type: ignore[no-untyped-def]
        return int(
            (
                await session.execute(select(func.count()).select_from(model).where(column))
            ).scalar_one()
        )

    assert await count(Version, Version.device_id == device_id) == 0
    assert await count(Project, Project.device_id == device_id) == 0
    assert await count(Asset, Asset.device_id == device_id) == 0
    assert await count(Edit, Edit.device_id == device_id) == 0
    assert await count(SafetyBlock, SafetyBlock.device_id == device_id) == 0
    assert await session.get(Device, device_id) is None

    assert summary.versions_deleted == 2
    assert summary.projects_deleted == 1
    assert summary.assets_deleted == 1
    assert summary.edits_deleted == 1
    assert summary.safety_blocks_deleted == 1


async def test_ledger_rows_are_anonymised_not_deleted(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """§5.3: *"Do not hard-delete. Financial records generally have a statutory
    retention period. Anonymise: null the device/user link, keep amounts and
    timestamps."*"""
    project, original = project_with_original
    await _populate(session, store, settings, device_id, project, original)

    before = (
        (await session.execute(select(CreditLedger).where(CreditLedger.device_id == device_id)))
        .scalars()
        .all()
    )
    assert len(before) == 2, "a signup grant and one debit"
    amounts_before = sorted(row.delta for row in before)
    created_before = sorted(row.created_at for row in before)

    summary = await account.delete_account(session, store, device_id)
    await session.commit()

    assert summary.ledger_rows_anonymised == 2
    # Nothing is left attached to the device...
    assert (
        await session.execute(
            select(func.count())
            .select_from(CreditLedger)
            .where(CreditLedger.device_id == device_id)
        )
    ).scalar_one() == 0
    # ...but the rows themselves survive, with their amounts and timestamps.
    orphaned = (
        (await session.execute(select(CreditLedger).where(CreditLedger.device_id.is_(None))))
        .scalars()
        .all()
    )
    assert len(orphaned) == 2
    assert sorted(row.delta for row in orphaned) == amounts_before
    assert sorted(row.created_at for row in orphaned) == created_before
    assert {row.reason for row in orphaned} == {
        LedgerReason.SIGNUP_GRANT,
        LedgerReason.EDIT_DEBIT,
    }
    # The edit link is severed too — otherwise the row would point at a deleted
    # `edits` row and the foreign key would refuse the delete above.
    assert all(row.edit_id is None for row in orphaned)


async def test_a_deleted_account_reports_a_zero_balance(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The anonymised rows must not still be summed for the device they used to
    belong to — otherwise a re-attesting device would inherit a balance."""
    project, original = project_with_original
    await _populate(session, store, settings, device_id, project, original)
    assert await credits.balance(session, device_id) > 0

    await account.delete_account(session, store, device_id)
    await session.commit()

    assert await credits.balance(session, device_id) == 0


async def test_another_device_is_untouched(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The one bug worth being paranoid about: a mis-scoped delete taking
    somebody else's photographs with it."""
    project, original = project_with_original
    await _populate(session, store, settings, device_id, project, original)

    other = Device(id=new_id(), platform="ios", attestation_key_id=new_id())
    session.add(other)
    await session.flush()
    other_project = Project(id=new_id(), device_id=other.id, source_width=800, source_height=600)
    session.add(other_project)
    await session.flush()
    other_version = await append_version(
        session,
        store,
        project=other_project,
        parent=None,
        kind=VersionKind.ORIGINAL,
        label="Original photo",
        image=make_jpeg(800, 600),
        width=800,
        height=600,
    )
    await credits.ensure_period_grant(session, other.id, settings, first_grant=True)
    await session.commit()

    # Captured before the deletion: `delete_account` expires the session, so
    # these attributes would otherwise lazily reload inside an assertion.
    other_device_id = other.id
    other_version_id = other_version.id
    other_version_key = other_version.storage_key

    await account.delete_account(session, store, device_id)
    await session.commit()

    assert await session.get(Device, other_device_id) is not None
    assert await session.get(Version, other_version_id) is not None
    assert await store.head(other_version_key) is not None
    assert await credits.balance(session, other_device_id) == settings.free_credits_per_month


async def test_deleting_an_account_with_nothing_in_it_works(
    session: AsyncSession, store: LocalObjectStore, device_id: str
) -> None:
    summary = await account.delete_account(session, store, device_id)
    await session.commit()
    assert summary.objects_deleted == 0
    assert summary.versions_deleted == 0
    assert await session.get(Device, device_id) is None


async def test_attestation_challenges_are_not_device_scoped_and_survive(
    session: AsyncSession, store: LocalObjectStore, device_id: str
) -> None:
    """Challenges carry no device link — they are consumed before a device row
    exists — so deletion neither can nor should touch them. `gc` sweeps them."""
    now = datetime.now(UTC)
    session.add(AttestChallenge(id=new_id(), nonce=new_id(), created_at=now, expires_at=now))
    await session.commit()

    await account.delete_account(session, store, device_id)
    await session.commit()

    assert (await session.execute(select(func.count(AttestChallenge.id)))).scalar_one() == 1


# ------------------------------------------------------- refusing to half-do it


async def test_an_unreachable_object_aborts_the_whole_deletion(
    session: AsyncSession,
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    """The behaviour that matters most: if the bytes cannot all go, nothing
    goes. Telling a user their photographs were erased while some remain is the
    one outcome worth failing loudly to avoid — and keeping the rows is what
    makes a retry able to find those objects again."""
    project, original = project_with_original
    await _populate(session, store, settings, device_id, project, original)
    # Read out of the ORM before the rollback below: `rollback()` expires every
    # instance, and a later attribute access would then lazily reload from
    # inside an assertion — IO in a place SQLAlchemy's async bridge refuses.
    doomed = original.storage_key
    original_version_id = original.id
    original_delete = store.delete

    async def flaky_delete(key: str) -> None:
        if key == doomed:
            raise ObjectStoreError("bucket said no")
        await original_delete(key)

    store.delete = flaky_delete  # type: ignore[method-assign]
    try:
        with pytest.raises(ApiError) as excinfo:
            await account.delete_account(session, store, device_id)
    finally:
        store.delete = original_delete  # type: ignore[method-assign]
    await session.rollback()

    assert excinfo.value.category == ErrorCategory.INTERNAL
    # Every row survives, so the retry below can still enumerate the objects.
    assert await session.get(Device, device_id) is not None
    assert await session.get(Version, original_version_id) is not None
    assert await credits.balance(session, device_id) > 0

    # And the retry finishes the job.
    await account.delete_account(session, store, device_id)
    await session.commit()
    assert await session.get(Device, device_id) is None
    assert await store.head(doomed) is None


# --------------------------------------------------------------- the endpoint


async def test_delete_me_returns_204_and_really_deletes(client) -> None:  # type: ignore[no-untyped-def]
    from tests.test_api_integration import (
        _attest,
        _create_project,
        _run_edit_to_completion,
        _upload_committed_asset,
    )

    headers = await _attest(client)
    asset_id = await _upload_committed_asset(client, headers)
    project = await _create_project(client, headers, asset_id)
    original_id = project["versions"][0]["id"]
    await _run_edit_to_completion(client, headers, project["id"], original_id, key="pre-delete")

    assert (await client.get("/v1/me", headers=headers)).status_code == 200

    response = await client.delete("/v1/me", headers=headers)
    assert response.status_code == 204
    assert response.content == b"", "a 204 with a body is malformed"

    # The project is gone even to the account that owned it.
    assert (await client.get(f"/v1/projects/{project['id']}", headers=headers)).status_code == 401


async def test_the_token_stops_working_immediately(client) -> None:  # type: ignore[no-untyped-def]
    """The token stays cryptographically valid for the rest of its ~15 minutes,
    so without a device lookup in `current_device_id` it would authenticate and
    then 500 on a foreign key. 401 is the truthful answer and re-attesting is
    the client's."""
    from tests.test_api_integration import _attest

    headers = await _attest(client)
    assert (await client.delete("/v1/me", headers=headers)).status_code == 204

    for method, path in [
        ("get", "/v1/me"),
        ("get", "/v1/projects"),
        ("delete", "/v1/me"),
    ]:
        response = await getattr(client, method)(path, headers=headers)
        assert response.status_code == 401, f"{method.upper()} {path} -> {response.status_code}"
        assert response.json()["error"]["category"] == "unauthorized"


async def test_delete_me_requires_authentication(client) -> None:  # type: ignore[no-untyped-def]
    response = await client.delete("/v1/me")
    assert response.status_code == 401
    assert response.json()["error"]["category"] == "unauthorized"


async def test_a_re_attesting_device_starts_clean(client) -> None:  # type: ignore[no-untyped-def]
    """After deletion the same hardware may attest again and gets a *new*
    account with a fresh grant — the device-reset farming 06 §7.4 already
    documents, whose stated fix is real accounts. Asserted so the behaviour is
    a recorded decision rather than a surprise."""
    from tests.test_api_integration import _attest

    headers = await _attest(client)
    before = (await client.get("/v1/me", headers=headers)).json()
    assert (await client.delete("/v1/me", headers=headers)).status_code == 204

    fresh_headers = await _attest(client)
    after = (await client.get("/v1/me", headers=fresh_headers)).json()
    assert after["credits"] == before["credits"]
    assert fresh_headers["Authorization"] != headers["Authorization"]
