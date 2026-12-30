"""Enqueue, poll, cancel.

plan/06-milestone-2-backend.md §6.1 to §6.5. `POST` returns 202 and the
client polls; `Idempotency-Key` is required, so `Try again` on the error screen
returns the existing job instead of risking a second charge.
"""

from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Header, Request, status
from sqlalchemy import select

from app.db.models import Edit, EditStatusValue, Version
from app.deps import DeviceDep, OwnerDep, ServicesDep, SessionDep, StoreDep, client_ip
from app.errors import MESSAGE, RETRYABLE, ApiError, ApiErrorBody, ErrorCategory
from app.observability import GenerationEvent
from app.schemas import EditAccepted, EditCreate, EditStatusView
from app.services import credits
from app.services import edits as edit_service
from app.services.projects import require_project, require_version, version_view

router = APIRouter(prefix="/v1", tags=["edits"])


@router.post(
    "/projects/{project_id}/edits",
    response_model=EditAccepted,
    status_code=status.HTTP_202_ACCEPTED,
)
async def create_edit(
    project_id: str,
    payload: EditCreate,
    background: BackgroundTasks,
    request: Request,
    device_id: DeviceDep,
    owner: OwnerDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
    # Bounded to the width of `edits.idempotency_key` (String(128)). Without
    # this the header is unbounded client input landing in a bounded column:
    # SQLite ignores the declared width, so every test passes, and Postgres
    # raises StringDataRightTruncation — a 500 that only ever appears in
    # production. Validated here instead of at the column so the caller gets a
    # 400 `invalid_request` rather than an internal error.
    idempotency_key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128),
) -> EditAccepted:
    container.device_limiter.check(device_id)
    container.ip_limiter.check(client_ip(request))

    project = await require_project(session, project_id, device_id)
    source = await require_version(session, payload.source_version_id, device_id)
    if source.project_id != project.id:
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="version is not in this project")

    from app.services.purchases import is_subscribed, subscriber_entity

    subscribed = is_subscribed(await subscriber_entity(session, owner))

    edit, created, attempts = await edit_service.create_edit(
        session,
        container.settings,
        device_id=device_id,
        credit_owner=owner,
        subscribed=subscribed,
        project=project,
        source=source,
        payload=payload,
        idempotency_key=idempotency_key,
        available=container.providers,
    )
    await container.event_sink.emit(
        GenerationEvent.from_edit(edit, environment=container.settings.env)
    )

    if created:
        # ADR-004: `attempts` is `model_router.rank`'s full ordering (capped
        # at `MAX_PROVIDER_ATTEMPTS`), each carrying its own
        # `estimated_cost_usd` — resolved to adapter instances here rather
        # than in `create_edit`, which only deals in `ProviderChoice` values
        # so it stays testable without a real `Services` container. `run_edit`
        # is the reliability layer that decides what "try the next one" means
        # (and re-checks each one's cost against the spend ceiling as it
        # runs); this router only assembles the ordered list.
        candidates = [
            (choice.route_key, choice.estimated_cost_usd, container.providers[choice.route_key])
            for choice in attempts
            if choice.route_key in container.providers
        ]
        if not candidates:  # pragma: no cover — rank() always includes a route `available` has
            candidates = [
                (
                    f"{edit.provider}:{edit.provider_model}",
                    edit.estimated_cost_usd,
                    container.provider,
                )
            ]

        # Runs after the response is sent, so the 202 is not held open by the
        # provider call it schedules.
        background.add_task(
            edit_service.run_edit,
            container.session_factory,
            store,
            candidates,
            container.settings,
            edit.id,
            container.event_sink,
        )

    return EditAccepted(
        edit_id=edit.id,
        status=_client_status(edit),
        poll_after_ms=edit_service.FIRST_POLL_MS,
    )


@router.get("/edits/{edit_id}", response_model=EditStatusView)
async def get_edit(
    edit_id: str,
    request: Request,
    device_id: DeviceDep,
    owner: OwnerDep,
    session: SessionDep,
    store: StoreDep,
    container: ServicesDep,
) -> EditStatusView:
    edit = await _require_edit(session, edit_id, device_id)

    # A wedged provider call would otherwise leave a running row and a debited
    # credit that nothing resolves, so every poll also reaps its own job.
    reaped = await edit_service.reap_expired(session, container.settings, edit=edit)
    await session.commit()
    for stale in reaped:
        await container.event_sink.emit(
            GenerationEvent.from_edit(stale, environment=container.settings.env)
        )

    view = None
    if edit.status == EditStatusValue.SUCCEEDED and edit.result_version_id:
        version = await session.get(Version, edit.result_version_id)
        if version is not None:
            view = await version_view(store, version, container.settings)

    error = None
    if edit.status in (EditStatusValue.FAILED, EditStatusValue.CANCELLED):
        category = ErrorCategory(edit.error_category or ErrorCategory.INTERNAL)
        error = ApiErrorBody(
            category=category,
            message=MESSAGE[category],
            request_id=getattr(request.state, "request_id", "unknown"),
            retryable=RETRYABLE[category],
            # `refunded` and `not_consumed` render the same reassurance string.
            # `consumed` has no approved copy and is unreachable (§13 dec. 5).
            credit="refunded" if edit.credit_refunded else "not_consumed",
        )

    return EditStatusView(
        edit_id=edit.id,
        status=_client_status(edit),
        stage=_client_stage(edit),
        poll_after_ms=edit_service.POLL_MS,
        version=view,
        error=error,
        credits_remaining=await credits.balance(session, owner),
    )


@router.post("/edits/{edit_id}/cancel", status_code=status.HTTP_204_NO_CONTENT)
async def cancel_edit(
    edit_id: str,
    device_id: DeviceDep,
    session: SessionDep,
    container: ServicesDep,
) -> None:
    """Not in doc 06's endpoint table, but `AiEditService.cancel` is part of the
    client interface ADR-003 row 3 fixed, and `edits.status` in 04 §8.1 already
    carries a `cancelled` value. Without it the client's cancel is a local abort
    that leaks a debited credit."""
    edit = await _require_edit(session, edit_id, device_id)
    await edit_service.cancel_edit(session, edit)
    await session.commit()
    await container.event_sink.emit(
        GenerationEvent.from_edit(edit, environment=container.settings.env)
    )


async def _require_edit(session: SessionDep, edit_id: str, device_id: str) -> Edit:
    result = await session.execute(
        select(Edit).where(Edit.id == edit_id, Edit.device_id == device_id)
    )
    edit = result.scalar_one_or_none()
    if edit is None:
        raise ApiError(ErrorCategory.INVALID_REQUEST, status_code=404, detail="no such edit")
    return edit


def _client_status(edit: Edit) -> str:
    """The client's `JobStatus` has four values and no `cancelled`
    (mobile/src/ai/types.ts). A cancelled job is reported as `failed`, which is
    what the client already handles — and its own cancel path never polls
    afterwards anyway."""
    return "failed" if edit.status == EditStatusValue.CANCELLED else edit.status


def _client_stage(edit: Edit) -> int:
    return max(0, min(2, edit.stage))
