"""Projects and the version chain.

plan/06-milestone-2-backend.md §6.2 and §6.6. `POST /projects` promotes a
committed asset into version 0 — the untouched original — by copying it out of
`incoming/` into the version prefix, which is what makes the original immutable:
nothing after this point ever writes to that key, and `incoming/` is swept after
24 h.
"""

from __future__ import annotations

import base64
import binascii
from datetime import datetime

from fastapi import APIRouter, Query, status
from sqlalchemy import select

from app.db.models import Asset, Project, VersionKind
from app.deps import DeviceDep, ServicesDep, SessionDep, StoreDep
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.schemas import ProjectCreate, ProjectPage, ProjectView
from app.services.projects import (
    ORIGINAL_LABEL,
    append_version,
    project_summary,
    project_view,
    require_project,
    require_version,
    truncate_after,
)
from app.services.projects import (
    delete_project as remove_project,
)
from app.services.projects import (
    delete_version as remove_version,
)

router = APIRouter(prefix="/v1/projects", tags=["projects"])


@router.post("", response_model=ProjectView, status_code=status.HTTP_201_CREATED)
async def create_project(
    payload: ProjectCreate,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> ProjectView:
    result = await session.execute(
        select(Asset).where(Asset.id == payload.asset_id, Asset.device_id == device_id)
    )
    asset = result.scalar_one_or_none()
    if asset is None or asset.committed_at is None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="asset unknown or not committed")
    if asset.objects_purged_at is not None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="asset expired; upload it again")
    assert asset.width is not None and asset.height is not None

    project = Project(
        id=new_id(),
        device_id=device_id,
        title=payload.title or "",
        source_width=asset.width,
        source_height=asset.height,
    )
    session.add(project)
    await session.flush()

    await append_version(
        session,
        store,
        project=project,
        parent=None,
        kind=VersionKind.ORIGINAL,
        label=ORIGINAL_LABEL,
        image=await store.get_bytes(asset.storage_key),
        width=asset.width,
        height=asset.height,
    )
    await session.commit()
    return await project_view(session, store, project, container.settings)


@router.get("", response_model=ProjectPage)
async def list_projects(
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    limit: int = Query(default=30, ge=1, le=100),
    cursor: str | None = None,
) -> ProjectPage:
    query = (
        select(Project)
        .where(Project.device_id == device_id, Project.deleted_at.is_(None))
        .order_by(Project.updated_at.desc(), Project.id.desc())
        .limit(limit + 1)
    )
    if cursor:
        marker = _decode_cursor(cursor)
        query = query.where(Project.updated_at < marker)

    rows = list((await session.execute(query)).scalars())
    page, has_more = rows[:limit], len(rows) > limit
    return ProjectPage(
        projects=[await project_summary(session, store, project) for project in page],
        next_cursor=_encode_cursor(page[-1].updated_at) if has_more and page else None,
    )


@router.get("/{project_id}", response_model=ProjectView)
async def get_project(
    project_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> ProjectView:
    project = await require_project(session, project_id, device_id)
    return await project_view(session, store, project, container.settings)


@router.post("/{project_id}/versions/{version_id}/truncate", response_model=ProjectView)
async def truncate(
    project_id: str,
    version_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> ProjectView:
    project = await require_project(session, project_id, device_id)
    version = await require_version(session, version_id, device_id)
    if version.project_id != project.id:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="version is not in this project")

    await truncate_after(session, project, version)
    await session.commit()
    return await project_view(session, store, project, container.settings)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
) -> None:
    project = await require_project(session, project_id, device_id)
    await remove_project(session, store, project)
    await session.commit()


@router.delete("/{project_id}/versions/{version_id}", response_model=ProjectView)
async def delete_version(
    project_id: str,
    version_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> ProjectView:
    project = await require_project(session, project_id, device_id)
    version = await require_version(session, version_id, device_id)
    if version.project_id != project.id:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="version is not in this project")

    await remove_version(session, store, project, version)
    await session.commit()
    return await project_view(session, store, project, container.settings)


def _encode_cursor(moment: datetime) -> str:
    return base64.urlsafe_b64encode(moment.isoformat().encode()).decode()


def _decode_cursor(cursor: str) -> datetime:
    try:
        return datetime.fromisoformat(base64.urlsafe_b64decode(cursor.encode()).decode())
    except (ValueError, binascii.Error) as exc:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="bad cursor") from exc
