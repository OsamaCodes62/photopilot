"""`DELETE /v1/projects/{id}` and `DELETE /v1/projects/{id}/versions/{id}`.

Unlike `services/gc.py`'s tiered sweep — which only reclaims a free-tier
version's bytes after its TTL, and never touches a currently-subscribed
device's at all — these two are an explicit, immediate user action: "delete
this" has to mean the bytes are gone now, on every tier, not "gone once your
tier's clock allows it". The interesting assertions are the same shape as
`test_account_deletion.py`'s: the objects are really gone, and the row
survives (for `edits.source_version_id`'s sake) rather than being removed.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Project, Version, VersionKind
from app.errors import ApiError
from app.services.projects import append_version, delete_project, delete_version, live_versions
from app.storage.keys import all_version_keys
from app.storage.local import LocalObjectStore
from tests.conftest import make_jpeg


async def _add_edit(
    session: AsyncSession, store: LocalObjectStore, project: Project, parent: Version
) -> Version:
    return await append_version(
        session,
        store,
        project=project,
        parent=parent,
        kind=VersionKind.AI_EDIT,
        label="golden hour",
        image=make_jpeg(project.source_width, project.source_height),
        width=project.source_width,
        height=project.source_height,
    )


async def test_delete_version_purges_objects_but_keeps_the_row(
    session: AsyncSession,
    store: LocalObjectStore,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    edited = await _add_edit(session, store, project, original)
    await session.commit()

    keys = all_version_keys(
        edited.device_id, edited.project_id, edited.id, stored_full_key=edited.storage_key
    )
    # Only the master and its two derivatives exist yet — export renditions are
    # named speculatively and created lazily, per `all_version_keys`'s own docstring.
    written = keys[:3]
    assert all([await store.head(key) is not None for key in written])

    await delete_version(session, store, project, edited)
    await session.commit()

    for key in keys:
        assert await store.head(key) is None, f"{key} survived deletion"

    row = await session.get(Version, edited.id)
    assert row is not None, "the row must survive for edits.source_version_id"
    assert row.pruned_at is not None
    assert row.objects_purged_at is not None

    live = await live_versions(session, project.id)
    assert [v.id for v in live] == [original.id]

    refreshed = await session.get(Project, project.id)
    assert refreshed is not None
    assert refreshed.active_version_id == original.id


async def test_delete_version_is_idempotent(
    session: AsyncSession,
    store: LocalObjectStore,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    edited = await _add_edit(session, store, project, original)
    await session.commit()

    await delete_version(session, store, project, edited)
    await session.commit()

    # A retry finds objects_purged_at already set and skips straight to the
    # (already-true) row marks, rather than re-deleting keys that are gone.
    await delete_version(session, store, project, edited)
    await session.commit()


async def test_delete_version_rejects_the_original(
    session: AsyncSession,
    store: LocalObjectStore,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    try:
        await delete_version(session, store, project, original)
    except ApiError as exc:
        assert exc.status_code == 400
    else:
        raise AssertionError("expected an ApiError")


async def test_delete_project_purges_every_live_version(
    session: AsyncSession,
    store: LocalObjectStore,
    project_with_original: tuple[Project, Version],
) -> None:
    project, original = project_with_original
    edited = await _add_edit(session, store, project, original)
    await session.commit()

    original_keys = all_version_keys(
        original.device_id, original.project_id, original.id, stored_full_key=original.storage_key
    )
    edited_keys = all_version_keys(
        edited.device_id, edited.project_id, edited.id, stored_full_key=edited.storage_key
    )

    await delete_project(session, store, project)
    await session.commit()

    for key in [*original_keys, *edited_keys]:
        assert await store.head(key) is None, f"{key} survived deletion"

    refreshed = await session.get(Project, project.id)
    assert refreshed is not None, "the row survives; only deleted_at hides it"
    assert refreshed.deleted_at is not None

    for version_id in (original.id, edited.id):
        row = await session.get(Version, version_id)
        assert row is not None
        assert row.objects_purged_at is not None
