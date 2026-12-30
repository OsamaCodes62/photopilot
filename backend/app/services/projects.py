"""Projects, the version chain, and the mapping from rows to client views.

plan/06-milestone-2-backend.md §6.6 and plan/04-data-model.md §3. The chain is
linear with truncation — the design is unambiguous
(`versions.slice(0, vIdx + 1).concat([v])`), there is no branch UI and no way to
express one — and truncation is a soft delete, because every truncated version
cost a real credit and an app whose error screen makes a point of credit honesty
should not vaporise paid work over a mis-tapped "Go back".

This module owns the one place where a `Version` row becomes a `VersionView`.
The column names differ from the field names on purpose (04 §8.1 owns the
former, 06 §6.3 the latter); keeping the translation in a single function is
what stops the two vocabularies leaking into each other.
"""

from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import Project, Version, VersionKind
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.imaging.geometry import DERIVATIVE_LONG_EDGE, derive
from app.logging import get_logger
from app.schemas import ProjectSummary, ProjectView, VersionView
from app.storage.base import ObjectStore, ObjectStoreError
from app.storage.keys import all_version_keys, derivative_key, full_key

ORIGINAL_LABEL = "Original photo"

_log = get_logger(__name__)


async def version_view(store: ObjectStore, version: Version, settings: Settings) -> VersionView:
    """Signed URLs are minted fresh on every read (§8.3), so a client that
    opens a project an hour later gets working URLs with no refresh endpoint
    and no stored URL to go stale."""
    url, _ = await store.presigned_get(version.storage_key)
    thumb_url, _ = await store.presigned_get(
        derivative_key(version.device_id, version.project_id, version.id, "thumb")
    )
    card_url, _ = await store.presigned_get(
        derivative_key(version.device_id, version.project_id, version.id, "card")
    )
    return VersionView(
        id=version.id,
        parent_version_id=version.parent_id,
        index=version.ordinal,
        kind="original" if version.kind == VersionKind.ORIGINAL else "ai_edit",
        label=version.label,
        has_mask=version.had_mask,
        width=version.width,
        height=version.height,
        byte_size=version.byte_size,
        created_at=version.created_at,
        url=url,
        thumb_url=thumb_url,
        card_url=card_url,
    )


async def project_view(
    session: AsyncSession, store: ObjectStore, project: Project, settings: Settings
) -> ProjectView:
    live = await live_versions(session, project.id)
    views = [await version_view(store, version, settings) for version in live]
    active = project.active_version_id or (live[-1].id if live else "")
    return ProjectView(
        id=project.id,
        title=project.title,
        created_at=project.created_at,
        updated_at=project.updated_at,
        active_version_id=active,
        versions=views,
    )


async def project_summary(
    session: AsyncSession, store: ObjectStore, project: Project
) -> ProjectSummary:
    live = await live_versions(session, project.id)
    cover = live[-1] if live else None
    cover_url = ""
    if cover is not None:
        cover_url, _ = await store.presigned_get(
            derivative_key(cover.device_id, cover.project_id, cover.id, "card")
        )
    return ProjectSummary(
        id=project.id,
        title=project.title,
        created_at=project.created_at,
        updated_at=project.updated_at,
        version_count=len(live),
        cover_url=cover_url,
    )


async def live_versions(session: AsyncSession, project_id: str) -> list[Version]:
    """The chain as the client sees it: pruned versions are gone from the rail
    even though their rows and objects survive for another 30 days."""
    result = await session.execute(
        select(Version)
        .where(Version.project_id == project_id, Version.pruned_at.is_(None))
        .order_by(Version.ordinal)
    )
    return list(result.scalars())


async def require_project(session: AsyncSession, project_id: str, device_id: str) -> Project:
    result = await session.execute(
        select(Project).where(
            Project.id == project_id,
            Project.device_id == device_id,
            Project.deleted_at.is_(None),
        )
    )
    project = result.scalar_one_or_none()
    if project is None:
        # 404 rather than 403 for a project owned by someone else: confirming
        # that an id exists is itself information.
        raise ApiError(ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such project")
    return project


async def require_version(session: AsyncSession, version_id: str, device_id: str) -> Version:
    result = await session.execute(
        select(Version).where(Version.id == version_id, Version.device_id == device_id)
    )
    version = result.scalar_one_or_none()
    if version is None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such version")
    return version


async def write_derivatives(
    store: ObjectStore, device_id: str, project_id: str, version_id: str, image: bytes
) -> None:
    """Exactly two derivatives, 192 px and 640 px (ADR-003 row 6) — the same
    two the client stores, so a cached tile and a fetched one are the same
    image at the same size."""
    for kind, long_edge in DERIVATIVE_LONG_EDGE.items():
        await store.put_bytes(
            derivative_key(device_id, project_id, version_id, kind),
            derive(image, long_edge),
            "image/jpeg",
        )


async def append_version(
    session: AsyncSession,
    store: ObjectStore,
    *,
    project: Project,
    parent: Version | None,
    kind: VersionKind,
    label: str,
    image: bytes,
    width: int,
    height: int,
    had_mask: bool = False,
    mask_json: dict[str, object] | None = None,
    prompt_version: str | None = None,
    provider: str | None = None,
    provider_model: str | None = None,
    provider_request_id: str | None = None,
    credit_cost: int = 0,
    mime_type: str = "image/jpeg",
) -> Version:
    """Write the pixels first, then the row.

    In that order because a row pointing at an object that does not exist
    renders a broken tile forever, whereas an object with no row is invisible
    and is swept by the lifecycle rule.
    """
    version_id = new_id()
    extension = "png" if mime_type == "image/png" else "jpg"
    key = full_key(project.device_id, project.id, version_id, extension=extension)
    await store.put_bytes(key, image, mime_type)
    await write_derivatives(store, project.device_id, project.id, version_id, image)

    ordinal = 0 if parent is None else parent.ordinal + 1
    version = Version(
        id=version_id,
        project_id=project.id,
        device_id=project.device_id,
        parent_id=parent.id if parent else None,
        ordinal=ordinal,
        kind=kind,
        label=label,
        had_mask=had_mask,
        width=width,
        height=height,
        byte_size=len(image),
        storage_key=key,
        prompt_version=prompt_version,
        provider=provider,
        provider_model=provider_model,
        provider_request_id=provider_request_id,
        credit_cost=credit_cost,
        mask_json=mask_json,
    )
    session.add(version)
    project.active_version_id = version_id
    project.updated_at = datetime.now(UTC)
    await session.flush()
    return version


async def truncate_after(session: AsyncSession, project: Project, version: Version) -> None:
    """Going back and generating again truncates. The rows and the objects
    stay; only `pruned_at` is set (§6.6 amendment 2)."""
    now = datetime.now(UTC)
    result = await session.execute(
        select(Version).where(
            Version.project_id == project.id,
            Version.ordinal > version.ordinal,
            Version.pruned_at.is_(None),
        )
    )
    for stale in result.scalars():
        stale.pruned_at = now
    project.active_version_id = version.id
    project.updated_at = now
    await session.flush()


async def _purge_objects_or_raise(store: ObjectStore, keys: list[str]) -> None:
    """Delete every key or none of them, the caller's rows unmarked either way.

    Mirrors `services/account.py`'s "resumable half-finished deletion" choice
    over `gc.py`'s "count failures and keep going": this runs from an explicit,
    one-shot user action with no next scheduled sweep to retry it, so a
    partial failure has to leave the row marks alone rather than report a
    photograph gone while some of its bytes remain.
    """
    failed: list[str] = []
    for key in keys:
        try:
            await store.delete(key)
        except ObjectStoreError as exc:
            failed.append(key)
            _log.warning("projects.object_delete_failed", key=key, error=type(exc).__name__)
    if failed:
        raise ApiError(
            ErrorCategory.INTERNAL,
            detail=f"{len(failed)} of {len(keys)} objects could not be deleted; nothing removed",
        )


async def delete_version(
    session: AsyncSession, store: ObjectStore, project: Project, version: Version
) -> None:
    """Explicit, user-requested deletion of one version.

    Unlike `truncate_after`'s implicit soft delete — bytes stay, swept later
    on whatever schedule the device's tier gives it (`services/gc.py`) — a
    version the user explicitly asked to delete has its objects purged now,
    regardless of subscription tier: "delete this" is a request to be rid of
    it, not a hint about when it may eventually be reclaimed.

    The row survives with `pruned_at` and `objects_purged_at` both set rather
    than being removed outright — `edits.source_version_id` is a real foreign
    key into it, and that audit trail behind a spent credit is not this
    action's to erase. `objects_purged_at` also makes this idempotent: a
    retry after a prior partial success skips straight to marking the row.
    """
    if version.kind == VersionKind.ORIGINAL:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            detail="the original cannot be deleted on its own; delete the project instead",
        )

    # Only for picking a new `active_version_id` below if `version` held it —
    # not a "some version must remain" guard, because the original is never
    # prunable and always live, so one always does.
    live = await live_versions(session, project.id)

    now = datetime.now(UTC)
    if version.objects_purged_at is None:
        keys = all_version_keys(
            version.device_id, version.project_id, version.id, stored_full_key=version.storage_key
        )
        await _purge_objects_or_raise(store, keys)
        version.objects_purged_at = now
    version.pruned_at = version.pruned_at or now

    if project.active_version_id == version.id:
        remaining = [v for v in live if v.id != version.id]
        project.active_version_id = remaining[-1].id if remaining else None
    project.updated_at = now
    await session.flush()

    _log.info("projects.version_deleted", project_id=project.id, version_id=version.id)


async def delete_project(session: AsyncSession, store: ObjectStore, project: Project) -> None:
    """Explicit, user-requested deletion of an entire project.

    Same "now, not on the tier's schedule" reasoning as `delete_version`,
    applied to every not-yet-purged version the project owns. Rows survive
    (same FK reason) and `Project.deleted_at` hides the project everywhere
    `require_project`/`list_projects` already filter on it — the effect a
    caller sees is identical to the row being gone.
    """
    now = datetime.now(UTC)
    versions = list(
        (
            await session.execute(
                select(Version).where(
                    Version.project_id == project.id, Version.objects_purged_at.is_(None)
                )
            )
        ).scalars()
    )

    keys: list[str] = []
    for v in versions:
        keys.extend(
            all_version_keys(v.device_id, v.project_id, v.id, stored_full_key=v.storage_key)
        )
    await _purge_objects_or_raise(store, keys)

    for v in versions:
        v.objects_purged_at = now
        v.pruned_at = v.pruned_at or now
    project.deleted_at = now
    project.updated_at = now
    await session.flush()

    _log.info("projects.project_deleted", project_id=project.id, versions_purged=len(versions))
