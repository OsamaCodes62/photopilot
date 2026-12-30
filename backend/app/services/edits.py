"""The edit job: enqueue, run, poll, refund.

plan/06-milestone-2-backend.md §6.1 and §6.5. A synchronous `POST` that blocks
for four to eight seconds is half the code and it is wrong, for reasons about
phones rather than servers: iOS suspends a backgrounded app and the socket dies;
walking out of Wi-Fi range drops the connection mid-request; and the design has
already promised "No edit was used", which is only a true sentence if the debit
and the outcome share a server transaction that survives the client going away.

So `POST` returns 202 and the client polls. The cost is one endpoint and a
`poll_after_ms` field. The benefit is that no credit is ever lost to a network
event.

The three stages are bound to phases that are actually real (§6.5). None of the
prototype's 1100/2300/3400 ms constants appear here — they were presentation
pacing for something that finished in 3.4 s. Stage 1 is held for exactly as long
as the provider takes, and the minimum-dwell smoothing that keeps a fast
response from strobing through three labels belongs on the client, because the
server's job is to report the true stage.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from rembg import new_session, remove
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.models import (
    Asset,
    Edit,
    EditJobType,
    EditStatusValue,
    Project,
    SafetyBlock,
    Version,
    VersionKind,
)
from app.errors import ApiError, CreditDisposition, ErrorCategory
from app.ids import new_id
from app.imaging.geometry import nearest_aspect_label, normalise_to_source_aspect, probe_dimensions
from app.logging import get_logger, prompt_fingerprint
from app.observability import GenerationEvent, OperationalEventSink
from app.prompting.system import PROMPT_VERSION
from app.providers import model_router
from app.providers.base import (
    ImageEditorProvider,
    ImageEditRequest,
    ImageEditResult,
    ImageSize,
    MaskSpec,
    SourceImage,
)
from app.providers.errors import ProviderError, ProviderFailure
from app.providers.model_router import ProviderChoice, RoutingContext
from app.providers.task_hint import analyze_intent
from app.schemas import EditCreate
from app.services import credits, spend
from app.services.projects import append_version, truncate_after
from app.storage.base import ObjectStore

#: §6.5. The first poll is sooner because stage 0 is short and a client that
#: asks again quickly gets a real stage rather than "queued".
FIRST_POLL_MS = 800
POLL_MS = 1000

#: Provider failure -> the client-visible category and what happens to the
#: credit (§6.4). Every provider failure that is not the user's fault refunds.
#:
#: **Every disposition here is `refunded`, and that is not an accident.** This
#: table is only ever consulted from `_terminal_failure`, which runs inside
#: `run_edit` — i.e. strictly *after* `create_edit` has already debited the
#: credit. A `not_consumed` disposition on any row would make `_fail` skip the
#: refund (it only refunds on `"refunded"`) while `routers/edits.py` still
#: reports `credit: "not_consumed"` to the client — the app would keep a
#: charged credit while saying "No edit was used", which is exactly the promise
#: the ledger exists to keep.
#:
#: §6.4's table does say `not_consumed` for `rate_limited`, and that is correct
#: for the *other* 429: PhotoPilot's own token bucket
#: (`security/limits.py`), which raises from the router before any debit
#: happens. The two paths share one client-visible category and need opposite
#: dispositions, so the pre-debit one lives at its raise site and every
#: post-debit one lives here.
FAILURE_MAP: dict[ProviderFailure, tuple[ErrorCategory, CreditDisposition]] = {
    ProviderFailure.TIMEOUT: (ErrorCategory.PROVIDER_TIMEOUT, "refunded"),
    ProviderFailure.RATE_LIMITED: (ErrorCategory.RATE_LIMITED, "refunded"),
    ProviderFailure.QUOTA_EXHAUSTED: (ErrorCategory.PROVIDER_UNAVAILABLE, "refunded"),
    ProviderFailure.CONTENT_BLOCKED: (ErrorCategory.CONTENT_BLOCKED, "refunded"),
    ProviderFailure.INVALID_REQUEST: (ErrorCategory.INVALID_REQUEST, "refunded"),
    ProviderFailure.BAD_RESPONSE: (ErrorCategory.INTERNAL, "refunded"),
    ProviderFailure.UNAVAILABLE: (ErrorCategory.PROVIDER_UNAVAILABLE, "refunded"),
}


def image_size_for(*, quality: str, width: int, height: int) -> ImageSize:
    """Choose the smallest provider tier that can hold the source long edge.

    High means "use the best model and preserve the source's useful detail",
    not "upscale every input to 4K". Standard follows the same source-aware
    rule but retains its 2K ceiling. This keeps a 750x1000 photo at 1K while a
    12 MP phone photo can still ask for 4K in High.
    """
    long_edge = max(width, height)
    if long_edge <= 512:
        source_tier: ImageSize = "512px"
    elif long_edge <= 1024:
        source_tier = "1K"
    elif long_edge <= 2048:
        source_tier = "2K"
    else:
        source_tier = "4K"

    if quality == "standard" and source_tier == "4K":
        return "2K"
    return source_tier


def job_deadline(settings: Settings) -> timedelta:
    """ADR-003 row 11: the server's number is picked first and the client's is
    derived from it, never the other way round.

    ADR-004: this is now the *maximum* budget across every provider this
    deploy could possibly route to, because it feeds `reap_expired`'s bulk
    sweep, which has no single edit's provider to key off. It stays a safe
    upper bound — a reaped job is late by at most the gap between providers'
    budgets, never early. `_job_budget_s` below is the precise, per-edit
    figure `_run_edit_inner` actually enforces."""
    longest = max(
        settings.gemini_timeout_s, settings.openai_timeout_s, settings.replicate_timeout_s
    )
    return timedelta(seconds=longest + settings.job_grace_s)


def _job_budget_s(settings: Settings, provider: str) -> float:
    return model_router.provider_timeout_s(settings, provider) + settings.job_grace_s


#: How many ranked candidates `run_edit` will actually try, in order, before
#: giving up — see `_run_edit_inner`. Bounded rather than "try every eligible
#: model": each extra attempt is extra wall-clock on a job a phone is polling,
#: and ADR-004's own Consequences note that a fallback candidate is not
#: guaranteed to cost the same as the primary pick, so an unbounded chain is
#: also an unbounded spend-ceiling surprise.
MAX_PROVIDER_ATTEMPTS = 2
_REMBG_SESSION = new_session("u2netp")


def _edit_owner(edit: Edit) -> credits.CreditOwner:
    """Whoever actually paid for this edit — `Edit.credit_owner_user_id` if
    it was signed in at debit time, else the edit's own device. See that
    column's docstring on why a refund must never re-derive this from the
    *current* caller instead."""
    if edit.credit_owner_user_id:
        return credits.CreditOwner(user_id=edit.credit_owner_user_id)
    return credits.CreditOwner(device_id=edit.device_id)


async def _validated_reference_ids(
    session: AsyncSession, device_id: str, payload: EditCreate
) -> list[str]:
    """The payload's reference asset ids, confirmed to exist, to be committed,
    and to belong to the calling device.

    Checked here rather than trusted, for the same reason `require_project`
    exists: an asset id is client input, and an uploaded-but-uncommitted row
    has no bytes behind it yet. Duplicates are rejected rather than silently
    collapsed — sending the same photograph twice is a client bug, and
    quietly fixing it hides it.
    """
    ids = payload.reference_asset_ids
    if not ids:
        return []
    if len(set(ids)) != len(ids):
        raise ApiError(ErrorCategory.INVALID_REQUEST, detail="duplicate reference_asset_ids")

    rows = await session.execute(
        select(Asset.id).where(
            Asset.id.in_(ids),
            Asset.device_id == device_id,
            Asset.committed_at.is_not(None),
            # Retention already deleted the photograph; the client re-uploads.
            Asset.objects_purged_at.is_(None),
        )
    )
    found = set(rows.scalars().all())
    missing = [asset_id for asset_id in ids if asset_id not in found]
    if missing:
        raise ApiError(
            ErrorCategory.INVALID_REQUEST,
            detail="unknown or uncommitted reference_asset_ids",
        )
    # Caller order is meaningful — it is the order the thumbnails were
    # attached in, and the order the model sees them.
    return list(ids)


def _reference_role(stored: str, references: int) -> Literal["style", "scene", "couple"]:
    """The role to frame the request with, falling back to an ordinary edit
    when the references it needs could not be read (see
    `_load_reference_images`): framing a scene or a couple that is not on the
    wire would tell the model about pictures it was never given."""
    if stored == "scene" and references >= 1:
        return "scene"
    if stored == "couple" and references >= 2:
        return "couple"
    return "style"


async def create_edit(
    session: AsyncSession,
    settings: Settings,
    *,
    device_id: str,
    credit_owner: credits.CreditOwner | None = None,
    subscribed: bool,
    project: Project,
    source: Version,
    payload: EditCreate,
    idempotency_key: str,
    available: Mapping[str, ImageEditorProvider],
) -> tuple[Edit, bool, list[ProviderChoice]]:
    """Create the job row and debit the edit's cost in the same transaction.

    Returns `(edit, created, attempts)`. A repeated `Idempotency-Key` returns
    the existing job, debits nothing, and an empty attempt list — so
    `Try again` on the error screen can never cost a second credit, and
    `routers/edits.py` knows not to schedule a second `run_edit`.

    `available` is `registry.get_available_providers`'s result — passed in
    rather than rebuilt here because it is long-lived (`deps.Services`), not
    a per-request thing. `attempts` is `model_router.rank`'s full ordering,
    capped at `MAX_PROVIDER_ATTEMPTS` — each carries its own
    `estimated_cost_usd`, because `run_edit`'s reliability layer re-checks the
    spend ceiling against *that* candidate's cost before trying it, not just
    the top pick's cost at enqueue time (ADR-004's Consequences flagged the
    gap; this is what closes it).
    """
    # Defaults to the device — the only owner that existed before accounts —
    # so every caller that predates `credit_owner` (tests included) keeps
    # debiting exactly where it always did.
    credit_owner = credit_owner or credits.CreditOwner(device_id=device_id)

    existing = await session.execute(
        select(Edit).where(Edit.device_id == device_id, Edit.idempotency_key == idempotency_key)
    )
    found = existing.scalar_one_or_none()
    if found is not None:
        return found, False, []

    await spend.check_safety_soft_lock(session, settings, device_id)

    reference_asset_ids = await _validated_reference_ids(session, device_id, payload)

    image_size = image_size_for(quality=payload.quality, width=source.width, height=source.height)
    background_removal = payload.job_type == EditJobType.BACKGROUND_REMOVAL.value
    credit_cost = (
        settings.background_removal_credit_cost
        if background_removal
        else settings.edit_credit_cost_high
        if payload.quality == "high"
        else settings.edit_credit_cost_standard
    )
    aspect = nearest_aspect_label(project.source_width, project.source_height)

    intent = analyze_intent(
        payload.prompt or "Remove background", has_mask=payload.mask is not None
    )
    routing_ctx = RoutingContext(
        entitlement_tier="standard" if subscribed else "free",
        task_hint=intent.task_hint,
        image_size=image_size,
        has_mask=payload.mask is not None,
        quality=payload.quality,
        complexity=intent.complexity,
        complexity_score=intent.complexity_score,
        # Source, plus the marked reference a mask adds, plus the user's own
        # reference photographs. `_eligible` drops any model without the
        # slots for all of them — see ModelProfile.max_input_images.
        input_images=1 + (1 if payload.mask is not None else 0) + len(reference_asset_ids),
    )
    ranked: list[ProviderChoice] = (
        [] if background_removal else model_router.rank(available, settings, routing_ctx)
    )
    if background_removal:
        choice = ProviderChoice("local:rembg-u2netp", "local", "rembg-u2netp", 0.0, 0.0, "local")
        attempts: list[ProviderChoice] = []
    else:
        choice = ranked[0]
        attempts = ranked[:MAX_PROVIDER_ATTEMPTS]
    if not background_removal:
        await spend.check_ceiling(session, settings, next_cost_usd=choice.estimated_cost_usd)

    edit = Edit(
        id=new_id(),
        device_id=device_id,
        project_id=project.id,
        source_version_id=source.id,
        idempotency_key=idempotency_key,
        job_type=payload.job_type,
        status=EditStatusValue.QUEUED,
        stage=0,
        user_intent=payload.prompt or "Remove background",
        mask_json=payload.mask.model_dump(mode="json") if payload.mask else None,
        reference_asset_ids=reference_asset_ids or None,
        reference_role=payload.reference_role,
        aspect_ratio=aspect,
        image_size=image_size,
        quality=payload.quality,
        credit_cost=credit_cost,
        provider=choice.provider,
        provider_model=choice.model_id,
        prompt_version=PROMPT_VERSION,
        estimated_cost_usd=choice.estimated_cost_usd,
        # Recorded now, not derived later from "is the caller signed in
        # today": a refund has to return credits to whoever actually paid,
        # which is fixed at debit time and must not drift if the caller
        # signs in or out before the job resolves.
        credit_owner_user_id=credit_owner.user_id,
    )
    session.add(edit)

    try:
        await session.flush()
    except IntegrityError:
        # Two identical requests raced. The unique index decided which one won;
        # return the winner rather than debiting twice.
        await session.rollback()
        again = await session.execute(
            select(Edit).where(Edit.device_id == device_id, Edit.idempotency_key == idempotency_key)
        )
        return again.scalar_one(), False, []

    # plan/16-pricing-and-margin.md §5.1 — a subscribed device draws down its
    # recurring Pro grant through this same ledger path rather than bypassing
    # it; `ensure_period_grant`'s `subscribed` branch is what keeps that
    # balance topped up every period. There is no more "subscribed, so skip
    # the debit" branch here.
    try:
        await credits.debit_for_edit(session, credit_owner, edit.id, amount=credit_cost)
    except credits.InsufficientCredits:
        await session.rollback()
        raise credits.no_credits_error() from None
    edit.credit_debited = True
    await session.commit()

    get_logger().info(
        "edit.enqueued",
        edit_id=edit.id,
        device_id=device_id,
        project_id=project.id,
        image_size=image_size,
        quality=payload.quality,
        credit_cost=edit.credit_cost,
        aspect_ratio=aspect,
        source_width=project.source_width,
        source_height=project.source_height,
        has_mask=payload.mask is not None,
        stroke_count=len(payload.mask.strokes) if payload.mask else 0,
        prompt_len=len(payload.prompt),
        prompt_sha=prompt_fingerprint(payload.prompt),
        entitlement_tier=routing_ctx.entitlement_tier,
        task_hint=routing_ctx.task_hint.value,
        intent_complexity=routing_ctx.complexity.value,
        intent_complexity_score=routing_ctx.complexity_score,
        intent_reasons=intent.reasons,
        estimated_cost_usd=choice.estimated_cost_usd,
        provider=choice.provider,
        provider_model=choice.model_id,
        routing_score=choice.score,
        routing_reason=choice.reason,
        # Every candidate `run_edit` may fall back to, in order, so a
        # decision is auditable after the fact even when the primary pick
        # succeeds and no fallback ever fires.
        candidates_considered=[c.route_key for c in ranked],
        prompt_version=PROMPT_VERSION,
    )
    return edit, True, attempts


async def run_edit(
    session_factory: async_sessionmaker[AsyncSession],
    store: ObjectStore,
    candidates: Sequence[tuple[str, float, ImageEditorProvider]],
    settings: Settings,
    edit_id: str,
    event_sink: OperationalEventSink | None = None,
) -> None:
    """The background task. Never raises — a job that dies with an unhandled
    exception is a credit the user paid for and a row nobody will ever
    resolve.

    `candidates` is `create_edit`'s ranked route list — `(route_key,
    estimated_cost_usd, adapter instance)` triples, best first. The cost
    travels with each candidate because the reliability layer re-checks the
    spend ceiling against *that* candidate's own price before trying it, not
    just once against the first pick — see `_attempt_candidates`. This is
    the layer ADR-004 keeps deliberately separate from `model_router.rank`'s
    scoring: this function decides what "try the next one" means and what it
    costs to do so, `rank` never does either.
    """
    try:
        async with session_factory() as session:
            edit = await session.get(Edit, edit_id)
            if edit is not None and edit.job_type == EditJobType.BACKGROUND_REMOVAL:
                await _run_background_removal(
                    session_factory, store, settings, edit_id, event_sink=event_sink
                )
                return
        await _run_edit_inner(
            session_factory, store, candidates, settings, edit_id, event_sink=event_sink
        )
    except Exception as exc:
        get_logger().exception("edit.crashed", edit_id=edit_id, error=type(exc).__name__)
        async with session_factory() as session:
            edit = await session.get(Edit, edit_id)
            if edit is not None and edit.status not in (
                EditStatusValue.SUCCEEDED,
                EditStatusValue.FAILED,
                EditStatusValue.CANCELLED,
            ):
                await _fail(
                    session, edit, ErrorCategory.INTERNAL, "refunded", detail=type(exc).__name__
                )
                await session.commit()
                if event_sink is not None:
                    await event_sink.emit(GenerationEvent.from_edit(edit, environment=settings.env))


async def _run_background_removal(
    session_factory: async_sessionmaker[AsyncSession],
    store: ObjectStore,
    settings: Settings,
    edit_id: str,
    *,
    event_sink: OperationalEventSink | None = None,
) -> None:
    """Run the small bundled u2netp model through the normal job lifecycle."""
    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status != EditStatusValue.QUEUED:
            return
        source = await session.get(Version, edit.source_version_id)
        project = await session.get(Project, edit.project_id)
        if source is None or project is None:
            await _fail(session, edit, ErrorCategory.INVALID_REQUEST, "refunded", detail="gone")
            await session.commit()
            return
        edit.status = EditStatusValue.RUNNING
        edit.stage = 1
        edit.updated_at = datetime.now(UTC)
        source_bytes = await store.get_bytes(source.storage_key)
        await session.commit()

    try:
        png = await asyncio.to_thread(remove, source_bytes, session=_REMBG_SESSION)
        width, height = probe_dimensions(png)
    except Exception as exc:
        await _terminal_failure(
            session_factory,
            edit_id,
            ProviderFailure.UNAVAILABLE,
            detail=type(exc).__name__,
            settings=settings,
            event_sink=event_sink,
        )
        return

    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status != EditStatusValue.RUNNING:
            return
        project = await session.get(Project, edit.project_id)
        source = await session.get(Version, edit.source_version_id)
        assert project is not None and source is not None
        edit.stage = 2
        await truncate_after(session, project, source)
        version = await append_version(
            session,
            store,
            project=project,
            parent=source,
            kind=VersionKind.AI_EDIT,
            label="Background removed",
            image=png,
            width=width,
            height=height,
            provider="local",
            provider_model="rembg-u2netp",
            provider_request_id=edit.id,
            credit_cost=edit.credit_cost,
            mime_type="image/png",
        )
        edit.status = EditStatusValue.SUCCEEDED
        edit.result_version_id = version.id
        edit.finished_at = datetime.now(UTC)
        edit.updated_at = edit.finished_at
        await session.commit()
        if event_sink is not None:
            await event_sink.emit(GenerationEvent.from_edit(edit, environment="unknown"))


async def _attempt_candidates(
    candidates: Sequence[tuple[str, float, ImageEditorProvider]],
    request: ImageEditRequest,
    settings: Settings,
    session_factory: async_sessionmaker[AsyncSession],
    edit_id: str,
) -> tuple[ImageEditResult | None, str, ProviderError | None]:
    """The reliability layer: try each candidate in order, stopping at the
    first success, the first non-retryable failure, or the first candidate
    the spend ceiling no longer has room for. Deliberately the only place
    that knows what "fall back" means — `model_router.rank` only ever
    decides the order and each candidate's `estimated_cost_usd`, never what
    happens when an attempt fails or what it costs to keep trying.

    **The budget re-check runs before every attempt, including the first**,
    against the ceiling as it stands *right now* — not the snapshot
    `create_edit` checked at enqueue time, which could be seconds to minutes
    stale by the time this background task actually runs, and which in any
    case only ever validated the first candidate's price. A candidate whose
    own `estimated_cost_usd` no longer fits is treated as a non-retryable
    `QUOTA_EXHAUSTED` failure — the same category (and the same `refunded`
    disposition, via `FAILURE_MAP`) a real vendor billing rejection gets,
    because from the user's perspective it is the identical fact: PhotoPilot
    could not afford to place this call.

    **This is not simply `estimated_cost_usd > spend.remaining_budget`.**
    `edit.estimated_cost_usd` — this edit's own first-choice cost — is
    already counted inside today's spend, because `create_edit` committed
    that row before this function ever runs. Comparing a candidate's cost
    against the raw remaining budget would therefore count this one edit's
    slot twice: once as already spent, once again as a new cost about to be
    spent. A retry is not a *second* commitment against the ceiling — it is
    a different candidate for the *same* slot `create_edit` already reserved
    — so this edit's own currently-recorded cost is added back before the
    comparison (`spend.remaining_budget_for_reattempt`).

    Returns `(result, route_key, error)`. `result` is `None` on total
    failure, in which case `error` is the *last* attempt's `ProviderError`
    (the most informative one to report, since it is what finally ran out of
    options) and `route_key` is meaningless. On success, `route_key` is
    which candidate actually produced `result` — never assume it is
    `candidates[0]`.
    """
    async with session_factory() as session:
        edit_row = await session.get(Edit, edit_id)
        assert edit_row is not None
        already_reserved_usd = edit_row.estimated_cost_usd

    last_error: ProviderError | None = None
    for attempt_index, (route_key, estimated_cost_usd, candidate) in enumerate(candidates):
        async with session_factory() as session:
            remaining = await spend.remaining_budget_for_reattempt(
                session, settings, already_reserved_usd=already_reserved_usd
            )
        if estimated_cost_usd > remaining:
            last_error = ProviderError(
                ProviderFailure.QUOTA_EXHAUSTED,
                retryable=False,
                detail=(
                    f"daily spend ceiling would be exceeded: needs "
                    f"${estimated_cost_usd:.4f}, ${remaining:.4f} remaining"
                ),
            )
            get_logger().warning(
                "edit.attempt_skipped_over_budget",
                request_id=request.request_id,
                attempt=attempt_index + 1,
                route_key=route_key,
                estimated_cost_usd=estimated_cost_usd,
                remaining_budget_usd=remaining,
            )
            # Stop rather than skip ahead looking for a cheaper later
            # candidate: `rank` orders by quality-per-dollar, not by cost, so
            # a later candidate is not guaranteed cheaper, and hunting for
            # one turns a bounded, predictable reliability layer into an
            # unbounded search the moment MAX_PROVIDER_ATTEMPTS ever grows.
            break

        provider_name = route_key.split(":", 1)[0]
        timeout_s = _job_budget_s(settings, provider_name)
        try:
            result = await asyncio.wait_for(candidate.edit(request), timeout=timeout_s)
        except TimeoutError:
            last_error = ProviderError(
                ProviderFailure.TIMEOUT, retryable=True, detail="job budget exhausted"
            )
        except ProviderError as exc:
            last_error = exc
        else:
            get_logger().info(
                "edit.attempt_succeeded" if attempt_index == 0 else "edit.fallback_succeeded",
                request_id=request.request_id,
                attempt=attempt_index + 1,
                route_key=route_key,
            )
            return result, route_key, None

        get_logger().warning(
            "edit.attempt_failed",
            request_id=request.request_id,
            attempt=attempt_index + 1,
            route_key=route_key,
            provider_failure=last_error.kind.value,
            retryable=last_error.retryable,
        )
        has_next_candidate = attempt_index + 1 < len(candidates)
        if not (last_error.retryable and has_next_candidate):
            break

    return None, "", last_error


async def _run_edit_inner(
    session_factory: async_sessionmaker[AsyncSession],
    store: ObjectStore,
    candidates: Sequence[tuple[str, float, ImageEditorProvider]],
    settings: Settings,
    edit_id: str,
    *,
    event_sink: OperationalEventSink | None = None,
) -> None:
    # --- stage 0: job accepted, source fetched, mask parsed, prompt built ---
    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status != EditStatusValue.QUEUED:
            return
        edit.status = EditStatusValue.RUNNING
        edit.stage = 0
        edit.updated_at = datetime.now(UTC)
        await session.commit()

        source_version = await session.get(Version, edit.source_version_id)
        project = await session.get(Project, edit.project_id)
        if source_version is None or project is None:
            await _fail(session, edit, ErrorCategory.INVALID_REQUEST, "refunded", detail="gone")
            await session.commit()
            if event_sink is not None:
                await event_sink.emit(GenerationEvent.from_edit(edit, environment=settings.env))
            return

        source_key = source_version.storage_key
        mask = MaskSpec.model_validate(edit.mask_json) if edit.mask_json else None
        references = await _load_reference_images(session, store, edit.reference_asset_ids)
        request = ImageEditRequest(
            request_id=edit.id,
            user_intent=edit.user_intent,
            source=SourceImage(
                data=await store.get_bytes(source_key),
                mime_type="image/jpeg",
                width=source_version.width,
                height=source_version.height,
            ),
            references=references,
            # A scene whose reference could not be read degrades to an
            # ordinary edit of the source rather than framing a scene that
            # is not on the wire (see `_load_reference_images`).
            reference_role=_reference_role(edit.reference_role, len(references)),
            mask=mask,
            aspect_ratio=edit.aspect_ratio,
            image_size=edit.image_size,
        )
        project_width, project_height = project.source_width, project.source_height

    # --- stage 1: in the provider's hands, held for as long as it takes ----
    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status != EditStatusValue.RUNNING:
            return
        edit.stage = 1
        edit.updated_at = datetime.now(UTC)
        await session.commit()

    result, succeeded_route_key, last_error = await _attempt_candidates(
        candidates, request, settings, session_factory, edit_id
    )
    if result is None:
        assert last_error is not None
        await _terminal_failure(
            session_factory,
            edit_id,
            last_error.kind,
            detail=last_error.detail,
            http_status=last_error.http_status,
            settings=settings,
            event_sink=event_sink,
        )
        return

    # --- stage 2: geometry normalised, objects written, row committed ------
    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status != EditStatusValue.RUNNING:
            return  # cancelled while the provider was working
        edit.stage = 2
        edit.provider_latency_ms = result.provider_latency_ms
        if succeeded_route_key != f"{edit.provider}:{edit.provider_model}":
            # A fallback candidate ran instead of `create_edit`'s original
            # pick — the persisted record has to say what actually happened,
            # not what was enqueued. That includes the cost: `spend.spent_today`
            # sums this column, so leaving the original (now-wrong) estimate
            # in place would under- or over-state the ceiling's own ledger for
            # every day this row is ever summed again.
            fallback_provider, _, fallback_model = succeeded_route_key.partition(":")
            edit.provider = fallback_provider
            edit.provider_model = fallback_model
            fallback_cost = next(
                (cost for key, cost, _ in candidates if key == succeeded_route_key), None
            )
            if fallback_cost is not None:
                edit.estimated_cost_usd = fallback_cost
        edit.updated_at = datetime.now(UTC)
        await session.commit()

        project = await session.get(Project, edit.project_id)
        source_version = await session.get(Version, edit.source_version_id)
        assert project is not None and source_version is not None

        try:
            normalised = normalise_to_source_aspect(result.image, project_width, project_height)
        except ProviderError as exc:
            await _terminal_failure(
                session_factory,
                edit_id,
                exc.kind,
                detail=exc.detail,
                settings=settings,
                event_sink=event_sink,
            )
            return

        width, height = probe_dimensions(normalised)

        # Going back and generating again truncates (§6.6). Soft-delete first,
        # so the new version's ordinal is the parent's + 1 with nothing in the way.
        await truncate_after(session, project, source_version)

        version = await append_version(
            session,
            store,
            project=project,
            parent=source_version,
            kind=VersionKind.AI_EDIT,
            label=edit.user_intent,
            image=normalised,
            width=width,
            height=height,
            had_mask=edit.mask_json is not None,
            mask_json=edit.mask_json,
            prompt_version=edit.prompt_version,
            provider=edit.provider,
            # ADR-004: the router's actual pick, recorded once at `create_edit`
            # time — not re-derived from `settings.gemini_model`, which would
            # be wrong the moment a route other than Gemini's default model
            # was chosen.
            provider_model=edit.provider_model,
            provider_request_id=edit.id,
            credit_cost=edit.credit_cost,
        )

        edit.status = EditStatusValue.SUCCEEDED
        edit.result_version_id = version.id
        edit.finished_at = datetime.now(UTC)
        edit.updated_at = edit.finished_at
        await session.commit()

    get_logger().info(
        "edit.succeeded",
        edit_id=edit_id,
        generation_state="succeeded",
        stage=2,
        provider_latency_ms=result.provider_latency_ms,
    )
    if event_sink is not None:
        await event_sink.emit(GenerationEvent.from_edit(edit, environment=settings.env))


async def _terminal_failure(
    session_factory: async_sessionmaker[AsyncSession],
    edit_id: str,
    kind: ProviderFailure,
    *,
    detail: str = "",
    http_status: int | None = None,
    settings: Settings,
    event_sink: OperationalEventSink | None = None,
) -> None:
    category, disposition = FAILURE_MAP[kind]
    async with session_factory() as session:
        edit = await session.get(Edit, edit_id)
        if edit is None or edit.status in (
            EditStatusValue.SUCCEEDED,
            EditStatusValue.FAILED,
            EditStatusValue.CANCELLED,
        ):
            return
        edit.failure_kind = kind
        edit.provider_http_status = http_status
        if kind == ProviderFailure.CONTENT_BLOCKED:
            session.add(SafetyBlock(id=new_id(), device_id=edit.device_id, edit_id=edit.id))
        await _fail(session, edit, category, disposition, detail=detail)
        await session.commit()
        if event_sink is not None:
            await event_sink.emit(GenerationEvent.from_edit(edit, environment=settings.env))


async def _fail(
    session: AsyncSession,
    edit: Edit,
    category: ErrorCategory,
    disposition: CreditDisposition,
    *,
    detail: str = "",
) -> None:
    """Mark the job failed and put the credit back.

    `detail` reaches the log and stops there — it is the field that carries
    provider text, and the response body is built from `category` alone (§9.3).
    """
    if disposition == "refunded" and edit.credit_debited and not edit.credit_refunded:
        await credits.refund_edit(session, _edit_owner(edit), edit.id, amount=edit.credit_cost)
        edit.credit_refunded = True
    edit.status = EditStatusValue.FAILED
    edit.error_category = category
    edit.finished_at = datetime.now(UTC)
    edit.updated_at = edit.finished_at

    get_logger().warning(
        "edit.failed",
        edit_id=edit.id,
        device_id=edit.device_id,
        generation_state="failed",
        stage=edit.stage,
        error_category=str(category),
        provider=edit.provider,
        provider_failure=edit.failure_kind,
        provider_http_status=edit.provider_http_status,
        detail=detail[:512],
    )


async def cancel_edit(session: AsyncSession, edit: Edit) -> None:
    """The client's `AiEditService.cancel`. A cancelled job refunds: the user
    chose to stop, and charging for a result nobody will ever see is the
    behaviour the credit-honesty copy exists to rule out."""
    if edit.status in (
        EditStatusValue.SUCCEEDED,
        EditStatusValue.FAILED,
        EditStatusValue.CANCELLED,
    ):
        return
    if edit.credit_debited and not edit.credit_refunded:
        await credits.refund_edit(session, _edit_owner(edit), edit.id, amount=edit.credit_cost)
        edit.credit_refunded = True
    edit.status = EditStatusValue.CANCELLED
    edit.finished_at = datetime.now(UTC)
    edit.updated_at = edit.finished_at
    await session.flush()


async def reap_expired(
    session: AsyncSession, settings: Settings, *, edit: Edit | None = None
) -> list[Edit]:
    """Fail and refund jobs that outlived their budget.

    Called on every poll for the polled job, and once at startup for every job
    a restart orphaned. Without it a wedged provider call leaves a `running`
    row and a debited credit that nothing will ever resolve.
    """
    cutoff = datetime.now(UTC) - job_deadline(settings)
    if edit is not None:
        candidates = [edit] if edit.created_at < cutoff else []
    else:
        result = await session.execute(
            select(Edit).where(
                or_(
                    Edit.status == EditStatusValue.QUEUED,
                    Edit.status == EditStatusValue.RUNNING,
                ),
                Edit.created_at < cutoff,
            )
        )
        candidates = list(result.scalars())

    for stale in candidates:
        if stale.status in (EditStatusValue.QUEUED, EditStatusValue.RUNNING):
            stale.failure_kind = ProviderFailure.TIMEOUT
            await _fail(
                session,
                stale,
                ErrorCategory.PROVIDER_TIMEOUT,
                "refunded",
                detail="reaped past job deadline",
            )
    return candidates


async def _load_reference_images(
    session: AsyncSession, store: Any, asset_ids: list[str] | None
) -> tuple[SourceImage, ...]:
    """The reference photographs' bytes, in the order the user attached them.

    Ownership was already checked at create time; this only has to fetch. An
    asset whose row or bytes have gone missing between enqueue and run is
    SKIPPED rather than failing the whole edit: the user is owed the edit
    they paid a credit for, and a missing style reference degrades it rather
    than invalidating it.
    """
    if not asset_ids:
        return ()

    rows = await session.execute(select(Asset).where(Asset.id.in_(asset_ids)))
    by_id = {asset.id: asset for asset in rows.scalars().all()}

    loaded: list[SourceImage] = []
    for asset_id in asset_ids:
        asset = by_id.get(asset_id)
        if asset is None or asset.width is None or asset.height is None:
            continue
        try:
            data = await store.get_bytes(asset.storage_key)
        except Exception:
            # Broad on purpose — see the docstring: a reference that cannot be
            # read degrades the edit, it does not fail one the user paid for.
            get_logger().warning("reference_asset_unreadable", asset_id=asset_id)
            continue
        loaded.append(
            SourceImage(
                data=data,
                mime_type="image/png" if asset.mime_type == "image/png" else "image/jpeg",
                width=asset.width,
                height=asset.height,
            )
        )
    return tuple(loaded)


def mask_json_of(payload: EditCreate) -> dict[str, Any] | None:
    return payload.mask.model_dump(mode="json") if payload.mask else None
