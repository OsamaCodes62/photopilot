"""Liveness and readiness.

`GET /health` echoes no configuration — a health endpoint that reports which
provider is selected or which bucket is configured is a reconnaissance endpoint
(§2.3). `GET /health/ready` checks the database and object storage and
deliberately does **not** call the provider: a readiness probe that costs money
and depends on a third party will eventually take the service down on its own.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Response
from sqlalchemy import text

from app.deps import ServicesDep

router = APIRouter(tags=["health"])


@router.get("/health")
async def health() -> dict[str, Literal["ok"]]:
    return {"status": "ok"}


@router.get("/health/ready")
async def ready(container: ServicesDep, response: Response) -> dict[str, object]:
    checks: dict[str, bool] = {}
    try:
        async with container.session_factory() as session:
            await session.execute(text("select 1"))
        checks["database"] = True
    except Exception:
        checks["database"] = False

    try:
        checks["storage"] = await container.store.health()
    except Exception:
        checks["storage"] = False

    ok = all(checks.values())
    response.status_code = 200 if ok else 503
    return {"status": "ok" if ok else "degraded", "checks": checks}
