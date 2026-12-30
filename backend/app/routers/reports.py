"""In-app reporting for AI-generated image results."""

from __future__ import annotations

from fastapi import APIRouter, status
from sqlalchemy import select

from app.db.models import GeneratedContentReport, Version, VersionKind
from app.deps import DeviceDep, SessionDep
from app.errors import ApiError, ErrorCategory
from app.schemas import GeneratedContentReportCreate

router = APIRouter(prefix="/v1/reports", tags=["reports"])


@router.post("", status_code=status.HTTP_204_NO_CONTENT)
async def create_report(
    payload: GeneratedContentReportCreate,
    device_id: DeviceDep,
    session: SessionDep,
) -> None:
    """Flag an owned AI result without sending the user out of the app."""
    version = (
        await session.execute(
            select(Version).where(Version.id == payload.version_id, Version.device_id == device_id)
        )
    ).scalar_one_or_none()
    if version is None or version.kind != VersionKind.AI_EDIT:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such generated result"
        )

    existing = await session.execute(
        select(GeneratedContentReport.id).where(
            GeneratedContentReport.device_id == device_id,
            GeneratedContentReport.version_id == version.id,
        )
    )
    if existing.scalar_one_or_none() is None:
        session.add(
            GeneratedContentReport(
                device_id=device_id,
                version_id=version.id,
                category=payload.category,
            )
        )
        await session.commit()
