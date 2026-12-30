"""The allow-listed generation projection written outside Postgres.

This type is intentionally boring. Adding a field here is a privacy decision:
the Mongo document may be visible to operators and the Vercel dashboard API.
Prompt text, masks, images, object keys, attestation ids, tokens and provider
error detail have no field and therefore cannot leak through a careless dump.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Protocol

from app.db.models import Edit


@dataclass(frozen=True, slots=True)
class GenerationEvent:
    edit_id: str
    environment: str
    status: str
    account_id: str
    project_id: str
    request_id: str
    provider: str | None
    provider_model: str | None
    quality: str
    estimated_cost_usd: float
    credit_cost: int
    credit_debited: bool
    credit_refunded: bool
    provider_latency_ms: int | None
    provider_http_status: int | None
    failure_kind: str | None
    error_category: str | None
    created_at: datetime
    updated_at: datetime
    finished_at: datetime | None

    @classmethod
    def from_edit(cls, edit: Edit, *, environment: str) -> GenerationEvent:
        return cls(
            edit_id=edit.id,
            environment=environment,
            status=str(edit.status),
            account_id=edit.device_id,
            project_id=edit.project_id,
            request_id=edit.id,
            provider=edit.provider,
            provider_model=edit.provider_model,
            quality=edit.quality,
            estimated_cost_usd=edit.estimated_cost_usd,
            credit_cost=edit.credit_cost,
            credit_debited=edit.credit_debited,
            credit_refunded=edit.credit_refunded,
            provider_latency_ms=edit.provider_latency_ms,
            provider_http_status=edit.provider_http_status,
            failure_kind=str(edit.failure_kind) if edit.failure_kind else None,
            error_category=str(edit.error_category) if edit.error_category else None,
            created_at=edit.created_at,
            updated_at=edit.updated_at,
            finished_at=edit.finished_at,
        )

    def document(self) -> dict[str, Any]:
        return {"_id": self.edit_id, **asdict(self)}


class OperationalEventSink(Protocol):
    async def start(self) -> None: ...

    async def emit(self, event: GenerationEvent) -> None: ...

    async def close(self) -> None: ...
