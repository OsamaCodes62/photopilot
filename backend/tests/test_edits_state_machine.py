"""The edit job: enqueue, run, refund, reap.

plan/06-milestone-2-backend.md §6.5 and §11 Step 9's acceptance criteria:
the mock lifecycle emits stages 0->1->2->succeeded; a provider timeout fails
and refunds; a duplicate Idempotency-Key produces one edit_id and one debit.

`StubProvider` stands in for `ImageEditorProvider` here rather than the real
mock provider, so failure modes (timeout, content-blocked, a bare crash) are
deterministic and instantaneous instead of governed by `random.Random` and a
multi-second sleep. The mock provider's own behaviour — seeding, the
golden-hour transform, failure injection tokens — is `test_provider_contract`'s
job.
"""

from __future__ import annotations

import asyncio
import io

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings
from app.db.models import (
    Edit,
    EditJobType,
    EditStatusValue,
    Project,
    SafetyBlock,
    Version,
    VersionKind,
)
from app.errors import ApiError, ErrorCategory
from app.providers.base import ImageEditResult
from app.providers.errors import ProviderError, ProviderFailure
from app.schemas import EditCreate
from app.services import credits
from app.services import edits as edit_service
from app.storage.local import LocalObjectStore
from tests.conftest import make_jpeg


def _transparent_png(width: int = 800, height: int = 600) -> bytes:
    from PIL import Image

    buffer = io.BytesIO()
    Image.new("RGBA", (width, height), (20, 30, 40, 0)).save(buffer, format="PNG")
    return buffer.getvalue()


class StubProvider:
    """A fully deterministic `ImageEditorProvider`."""

    name = "stub"

    def __init__(
        self,
        *,
        result: ImageEditResult | None = None,
        error: Exception | None = None,
        delay_s: float = 0.0,
    ) -> None:
        self._result = result
        self._error = error
        self._delay_s = delay_s

    async def edit(self, request: object) -> ImageEditResult:
        if self._delay_s:
            await asyncio.sleep(self._delay_s)
        if self._error is not None:
            raise self._error
        assert self._result is not None
        return self._result

    async def health(self) -> bool:
        return True


def _stub_result(width: int = 800, height: int = 600) -> ImageEditResult:
    return ImageEditResult(
        image=make_jpeg(width, height, color=(200, 150, 50)),
        mime_type="image/jpeg",
        width=width,
        height=height,
        provider_latency_ms=5,
    )


async def _grant_and_create_edit(
    session: AsyncSession,
    settings: Settings,
    device_id: str,
    project: Project,
    source: Version,
    *,
    idempotency_key: str = "idem-1",
    prompt: str = "make it golden hour",
) -> Edit:
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    edit, _created, _ranked = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=False,
        project=project,
        source=source,
        payload=EditCreate(source_version_id=source.id, prompt=prompt),
        idempotency_key=idempotency_key,
        # Mock is never a catalog route (ADR-004's router only knows about
        # real, paid models), so an empty `available` reproduces exactly the
        # pre-router behaviour: `model_router.choose` falls back to
        # `settings.provider`'s own route regardless of what is passed here.
        available={},
    )
    return edit


# --------------------------------------------------------------- create_edit


async def test_create_edit_debits_exactly_one_standard_edits_cost(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)

    assert edit.credit_debited is True
    assert (
        await credits.balance(session, device_id)
        == settings.free_credits_per_month - settings.edit_credit_cost_standard
    )


async def test_background_removal_uses_local_rembg_not_an_ai_provider(
    session: AsyncSession,
    settings: Settings,
    device_id: str,
    project_with_original,
    store,
    session_factory: async_sessionmaker[AsyncSession],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    edit, created, candidates = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=False,
        project=project,
        source=original,
        payload=EditCreate(source_version_id=original.id, job_type="background_removal"),
        idempotency_key="remove-background",
        available={},
    )
    assert created and candidates == []
    assert edit.job_type == EditJobType.BACKGROUND_REMOVAL
    assert edit.credit_cost == 1

    received: list[bytes] = []

    def local_remove(source: bytes, *, session: object) -> bytes:
        received.append(source)
        return _transparent_png()

    monkeypatch.setattr(edit_service, "remove", local_remove)
    await edit_service.run_edit(session_factory, store, [], settings, edit.id)

    assert received == [await store.get_bytes(original.storage_key)]
    stored = await session.get(Edit, edit.id)
    assert stored is not None
    await session.refresh(stored)
    assert stored.status == EditStatusValue.SUCCEEDED
    result = await session.get(Version, stored.result_version_id)
    assert result is not None and result.storage_key.endswith("full.png")
    assert (await store.head(result.storage_key)).mime_type == "image/png"


@pytest.mark.parametrize(
    ("quality", "width", "height", "expected"),
    [
        ("standard", 320, 512, "512px"),
        ("high", 320, 512, "512px"),
        ("standard", 750, 1000, "1K"),
        ("high", 750, 1000, "1K"),
        ("standard", 1536, 2048, "2K"),
        ("high", 1536, 2048, "2K"),
        ("standard", 3024, 4032, "2K"),
        ("high", 3024, 4032, "4K"),
    ],
)
def test_image_size_matches_source_without_exceeding_quality_cap(
    quality: str, width: int, height: int, expected: str
) -> None:
    assert edit_service.image_size_for(quality=quality, width=width, height=height) == expected


async def test_high_quality_matches_source_tier_and_debits_the_high_tier_cost(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()

    available = {
        "gemini:gemini-3.1-flash-image": object(),
        "gemini:gemini-3-pro-image": object(),
    }
    edit, created, _ranked = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=False,
        project=project,
        source=original,
        payload=EditCreate(
            source_version_id=original.id,
            prompt="make it high resolution",
            quality="high",
        ),
        idempotency_key="high-quality",
        available=available,  # type: ignore[arg-type]
    )

    assert created is True
    assert edit.quality == "high"
    # The fixture is 800x600: High selects the premium model but does not
    # pointlessly upscale the source to 4K.
    assert edit.image_size == "1K"
    assert edit.credit_cost == settings.edit_credit_cost_high
    assert edit.provider_model == "gemini-3-pro-image"
    assert (
        await credits.balance(session, device_id)
        == settings.free_credits_per_month - settings.edit_credit_cost_high
    )


async def test_create_edit_with_repeated_idempotency_key_costs_one_edit_total(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()

    payload = EditCreate(source_version_id=original.id, prompt="make it golden hour")
    first, created_first, _ranked_first = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=False,
        project=project,
        source=original,
        payload=payload,
        idempotency_key="same-key",
        available={},
    )
    balance_after_first = await credits.balance(session, device_id)

    second, created_second, _ranked_second = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=False,
        project=project,
        source=original,
        payload=payload,
        idempotency_key="same-key",
        available={},
    )
    balance_after_second = await credits.balance(session, device_id)

    assert created_first is True
    assert created_second is False
    assert first.id == second.id
    assert balance_after_second == balance_after_first


async def test_create_edit_raises_no_credits_when_balance_is_zero(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    # Deliberately no `ensure_period_grant` — balance stays at zero.
    with pytest.raises(ApiError) as exc_info:
        await edit_service.create_edit(
            session,
            settings,
            device_id=device_id,
            subscribed=False,
            project=project,
            source=original,
            payload=EditCreate(source_version_id=original.id, prompt="hello"),
            idempotency_key="idem-no-credits",
            available={},
        )
    assert exc_info.value.category == ErrorCategory.NO_CREDITS
    assert exc_info.value.credit == "not_consumed"


async def test_subscribed_device_debits_its_pro_grant_instead_of_bypassing_the_ledger(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    """plan/16-pricing-and-margin.md §5.1 — a subscriber's edits draw down a
    real, recurring grant through the same ledger path as everyone else.
    There is no more `credit_cost=0` short-circuit for `subscribed=True`."""
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, subscribed=True)
    await session.commit()
    assert await credits.balance(session, device_id) == settings.pro_monthly_grant_credits

    edit, created, _ranked = await edit_service.create_edit(
        session,
        settings,
        device_id=device_id,
        subscribed=True,
        project=project,
        source=original,
        payload=EditCreate(source_version_id=original.id, prompt="make it golden hour"),
        idempotency_key="subscribed-1",
        available={},
    )

    assert created is True
    assert edit.credit_cost == settings.edit_credit_cost_standard
    assert edit.credit_debited is True
    assert (
        await credits.balance(session, device_id)
        == settings.pro_monthly_grant_credits - settings.edit_credit_cost_standard
    )


async def test_subscribed_device_still_hits_no_credits_once_its_grant_is_exhausted(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    # Exactly one standard edit's worth: the second edit must find the
    # grant exhausted, whatever the denomination happens to be.
    small_grant = settings.model_copy(
        update={"pro_monthly_grant_credits": settings.edit_credit_cost_standard}
    )
    await credits.ensure_period_grant(session, device_id, small_grant, subscribed=True)
    await session.commit()

    _first, created, _ranked = await edit_service.create_edit(
        session,
        small_grant,
        device_id=device_id,
        subscribed=True,
        project=project,
        source=original,
        payload=EditCreate(source_version_id=original.id, prompt="make it golden hour"),
        idempotency_key="subscribed-exhaust-1",
        available={},
    )
    assert created is True
    assert await credits.balance(session, device_id) == 0

    with pytest.raises(ApiError) as exc_info:
        await edit_service.create_edit(
            session,
            small_grant,
            device_id=device_id,
            subscribed=True,
            project=project,
            source=original,
            payload=EditCreate(source_version_id=original.id, prompt="another edit"),
            idempotency_key="subscribed-exhaust-2",
            available={},
        )
    assert exc_info.value.category == ErrorCategory.NO_CREDITS
    assert exc_info.value.credit == "not_consumed"


# ------------------------------------------------------------------ run_edit


async def test_regenerating_from_the_same_source_twice_does_not_collide_on_ordinal(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """Regression: `append_version` assigns `ordinal = parent.ordinal + 1` and
    `truncate_after` soft-deletes rather than removing the truncated row, so
    generating twice from the same source version — the exact "go back and
    generate again" flow §6.6 describes as the headline interaction — reuses
    the ordinal the first generation's now-pruned version held. A table-wide
    unique constraint on (project_id, ordinal) raised IntegrityError on this
    path; the fix scopes the constraint to live (`pruned_at IS NULL`) rows
    only (app/db/models.py's Version.__table_args__, migration 0001)."""
    project, original = project_with_original
    provider = StubProvider(result=_stub_result(project.source_width, project.source_height))

    async with session_factory() as session:
        first_edit = await _grant_and_create_edit(
            session, settings, device_id, project, original, idempotency_key="first"
        )
        first_id = first_edit.id
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, first_id
    )

    async with session_factory() as session:
        second_edit = await _grant_and_create_edit(
            session, settings, device_id, project, original, idempotency_key="second"
        )
        second_id = second_edit.id
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, second_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, second_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.SUCCEEDED
        assert refreshed.result_version_id is not None


async def test_run_edit_success_reaches_stage_two_and_appends_a_version(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    provider = StubProvider(result=_stub_result(project.source_width, project.source_height))
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.SUCCEEDED
        assert refreshed.stage == 2
        assert refreshed.result_version_id is not None

        version = await session.get(Version, refreshed.result_version_id)
        assert version is not None
        assert version.kind == VersionKind.AI_EDIT
        assert version.ordinal == original.ordinal + 1
        assert (version.width, version.height) == (project.source_width, project.source_height)


async def test_run_edit_provider_error_fails_and_refunds(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id
        balance_before = await credits.balance(session, device_id)

    provider = StubProvider(
        error=ProviderError(ProviderFailure.UNAVAILABLE, retryable=True, detail="upstream 503")
    )
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.PROVIDER_UNAVAILABLE
        assert refreshed.credit_refunded is True
        assert await credits.balance(session, device_id) == balance_before + refreshed.credit_cost


async def test_run_edit_timeout_is_reported_as_provider_timeout_and_refunds(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    project, original = project_with_original
    # A budget far shorter than the stub's delay forces `asyncio.wait_for` to
    # raise, exercising the same path a wedged real call would hit.
    short_budget_settings = settings.model_copy(
        update={"gemini_timeout_s": 0.01, "job_grace_s": 0.0}
    )
    async with session_factory() as session:
        edit = await _grant_and_create_edit(
            session, short_budget_settings, device_id, project, original
        )
        edit_id = edit.id

    provider = StubProvider(result=_stub_result(), delay_s=2.0)
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], short_budget_settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.PROVIDER_TIMEOUT
        assert refreshed.credit_refunded is True


async def test_run_edit_content_blocked_records_a_safety_block_and_refunds(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    provider = StubProvider(
        error=ProviderError(ProviderFailure.CONTENT_BLOCKED, retryable=False, detail="unsafe")
    )
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.CONTENT_BLOCKED
        assert refreshed.credit_refunded is True

        blocks = (
            (await session.execute(select(SafetyBlock).where(SafetyBlock.edit_id == edit_id)))
            .scalars()
            .all()
        )
        assert len(blocks) == 1


async def test_run_edit_falls_back_to_the_second_candidate_on_a_retryable_failure(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """ADR-004's reliability layer: the first candidate failing with a
    retryable error must not fail the whole edit if a second candidate is
    available — and the row must end up recording *which one actually ran*,
    not the original pick."""
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    failing = StubProvider(
        error=ProviderError(ProviderFailure.UNAVAILABLE, retryable=True, detail="upstream 503")
    )
    succeeding = StubProvider(result=_stub_result(project.source_width, project.source_height))
    await edit_service.run_edit(
        session_factory,
        store,
        [
            ("replicate:flux-kontext-pro", 0.04, failing),
            ("gemini:gemini-3.1-flash-image", 0.067, succeeding),
        ],
        settings,
        edit_id,
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.SUCCEEDED
        assert refreshed.result_version_id is not None
        # The row reflects the candidate that actually produced the result,
        # not `create_edit`'s original (now-failed) pick.
        assert refreshed.provider == "gemini"
        assert refreshed.provider_model == "gemini-3.1-flash-image"

        version = await session.get(Version, refreshed.result_version_id)
        assert version is not None
        assert version.provider == "gemini"
        assert version.provider_model == "gemini-3.1-flash-image"


async def test_run_edit_does_not_fall_back_on_a_non_retryable_failure(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """The mirror image: a second candidate existing is not itself licence to
    try it — a non-retryable failure (content blocked, invalid request) must
    still fail immediately, exactly as it would with only one candidate."""
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    failing = StubProvider(
        error=ProviderError(ProviderFailure.CONTENT_BLOCKED, retryable=False, detail="unsafe")
    )
    never_called = StubProvider(result=_stub_result(project.source_width, project.source_height))
    await edit_service.run_edit(
        session_factory,
        store,
        [
            ("replicate:flux-kontext-pro", 0.04, failing),
            ("gemini:gemini-3.1-flash-image", 0.067, never_called),
        ],
        settings,
        edit_id,
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.CONTENT_BLOCKED
        # Never overwritten by a fallback that should never have run.
        assert refreshed.provider == "mock"


async def test_run_edit_skips_a_fallback_candidate_that_would_exceed_the_spend_ceiling(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """ADR-004's Consequences named this gap directly: a fallback attempt was
    not re-checked against the spend ceiling at its own price. A candidate
    whose own cost no longer fits inside the remaining budget must be
    skipped rather than tried — the edit fails (refunded), and the expensive
    candidate is never actually invoked."""
    project, original = project_with_original
    tight_settings = settings.model_copy(update={"daily_spend_ceiling_usd": 0.15})
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, tight_settings, device_id, project, original)
        edit_id = edit.id
        balance_before = await credits.balance(session, device_id)

    failing = StubProvider(
        error=ProviderError(ProviderFailure.UNAVAILABLE, retryable=True, detail="upstream 503")
    )
    too_expensive = StubProvider(result=_stub_result(project.source_width, project.source_height))
    await edit_service.run_edit(
        session_factory,
        store,
        [
            ("replicate:flux-kontext-pro", 0.05, failing),
            ("openai:gpt-image-1.5-high", 0.20, too_expensive),
        ],
        tight_settings,
        edit_id,
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.PROVIDER_UNAVAILABLE
        assert refreshed.credit_refunded is True
        assert await credits.balance(session, device_id) == balance_before + refreshed.credit_cost
        # Never overwritten by a fallback that never actually ran.
        assert refreshed.provider == "mock"


async def test_run_edit_skips_even_the_first_candidate_once_the_ceiling_has_tightened(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """The budget re-check is not only for fallback attempts — it runs before
    *every* attempt, including the first, because time passes between
    `create_edit`'s enqueue-time check and this background task actually
    running, and other spending in that gap (modelled here as the ceiling
    itself tightening, the same observable effect) can eat the room a
    request was originally approved against."""
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id
        balance_before = await credits.balance(session, device_id)

    tightened = settings.model_copy(update={"daily_spend_ceiling_usd": 0.01})
    never_called = StubProvider(result=_stub_result(project.source_width, project.source_height))
    await edit_service.run_edit(
        session_factory,
        store,
        [("replicate:flux-kontext-pro", 0.05, never_called)],
        tightened,
        edit_id,
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.PROVIDER_UNAVAILABLE
        assert refreshed.credit_refunded is True
        assert await credits.balance(session, device_id) == balance_before + refreshed.credit_cost


async def test_run_edit_reports_the_last_candidates_error_when_every_attempt_fails(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id
        balance_before = await credits.balance(session, device_id)

    first = StubProvider(
        error=ProviderError(ProviderFailure.UNAVAILABLE, retryable=True, detail="first 503")
    )
    second = StubProvider(
        error=ProviderError(ProviderFailure.RATE_LIMITED, retryable=True, detail="second 429")
    )
    await edit_service.run_edit(
        session_factory,
        store,
        [
            ("replicate:flux-kontext-pro", 0.04, first),
            ("openai:gpt-image-1.5-medium", 0.034, second),
        ],
        settings,
        edit_id,
    )

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        # The second (last-attempted) failure's category, not the first's.
        assert refreshed.error_category == ErrorCategory.RATE_LIMITED
        assert refreshed.credit_refunded is True
        assert await credits.balance(session, device_id) == balance_before + refreshed.credit_cost


async def test_run_edit_never_raises_on_an_unexpected_crash_and_still_refunds(
    session_factory: async_sessionmaker[AsyncSession],
    store: LocalObjectStore,
    settings: Settings,
    device_id: str,
    project_with_original,
) -> None:
    """`run_edit`'s docstring is explicit: it must never raise, because an
    unhandled exception here is a debited credit and a job row nobody will
    ever resolve."""
    project, original = project_with_original
    async with session_factory() as session:
        edit = await _grant_and_create_edit(session, settings, device_id, project, original)
        edit_id = edit.id

    provider = StubProvider(error=RuntimeError("something the provider layer never typed"))
    await edit_service.run_edit(
        session_factory, store, [("stub:stub", 0.01, provider)], settings, edit_id
    )  # must not raise

    async with session_factory() as session:
        refreshed = await session.get(Edit, edit_id)
        assert refreshed is not None
        assert refreshed.status == EditStatusValue.FAILED
        assert refreshed.error_category == ErrorCategory.INTERNAL
        assert refreshed.credit_refunded is True


# --------------------------------------------------------------- cancel_edit


async def test_cancel_edit_before_it_runs_refunds_and_marks_cancelled(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    balance_before = await credits.balance(session, device_id)

    await edit_service.cancel_edit(session, edit)
    await session.commit()

    assert edit.status == EditStatusValue.CANCELLED
    assert edit.credit_refunded is True
    assert await credits.balance(session, device_id) == balance_before + edit.credit_cost


async def test_cancel_edit_on_an_already_terminal_edit_is_a_no_op(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    edit.status = EditStatusValue.SUCCEEDED
    await session.commit()
    balance_before = await credits.balance(session, device_id)

    await edit_service.cancel_edit(session, edit)
    await session.commit()

    assert edit.status == EditStatusValue.SUCCEEDED
    assert edit.credit_refunded is False
    assert await credits.balance(session, device_id) == balance_before


# -------------------------------------------------------------- reap_expired


async def test_reap_expired_fails_a_stale_running_job_in_the_bulk_sweep(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    edit.status = EditStatusValue.RUNNING
    edit.stage = 1
    # Push the row's created_at safely before the reaper's cutoff.
    from datetime import UTC, datetime, timedelta

    edit.created_at = datetime.now(UTC) - edit_service.job_deadline(settings) - timedelta(minutes=1)
    await session.commit()
    balance_before = await credits.balance(session, device_id)

    await edit_service.reap_expired(session, settings)
    await session.commit()

    assert edit.status == EditStatusValue.FAILED
    assert edit.failure_kind == ProviderFailure.TIMEOUT
    assert edit.credit_refunded is True
    assert await credits.balance(session, device_id) == balance_before + edit.credit_cost


async def test_reap_expired_single_edit_path_used_by_the_poll_endpoint(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    edit.status = EditStatusValue.RUNNING
    from datetime import UTC, datetime, timedelta

    edit.created_at = datetime.now(UTC) - edit_service.job_deadline(settings) - timedelta(minutes=1)
    await session.commit()

    await edit_service.reap_expired(session, settings, edit=edit)
    await session.commit()

    assert edit.status == EditStatusValue.FAILED
    assert edit.failure_kind == ProviderFailure.TIMEOUT


async def test_reap_expired_leaves_a_fresh_running_job_alone(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    edit = await _grant_and_create_edit(session, settings, device_id, project, original)
    edit.status = EditStatusValue.RUNNING
    await session.commit()

    await edit_service.reap_expired(session, settings, edit=edit)
    await session.commit()

    assert edit.status == EditStatusValue.RUNNING
