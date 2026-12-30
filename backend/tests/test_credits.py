"""The credit ledger.

plan/06-milestone-2-backend.md §7.3 and §11 Step 8. The ledger is append-only
and the balance is a projection, never a mutable column — these tests exist
because a double-debit or a double-refund would otherwise be silent, and the
design's "No edit was used — 7 edits left" copy is only a true sentence if
these invariants hold.

`CreditLedger.edit_id` is a real foreign key to `edits.id`, so every debit or
refund test below needs an actual `Edit` row to point at — not just any
string — the same way production never debits against an edit that does not
exist. `_make_edit_row` inserts the minimal row `project_with_original`'s
project and version make possible, deliberately bypassing
`services.edits.create_edit` so these tests stay about the ledger and not
about the job state machine (that is `test_edits_state_machine.py`'s job).
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import CreditLedger, Edit, LedgerReason, Project, Version
from app.errors import ErrorCategory
from app.ids import new_id
from app.services import credits


async def _make_edit_row(
    session: AsyncSession, device_id: str, project: Project, source: Version
) -> str:
    edit = Edit(
        id=new_id(),
        device_id=device_id,
        project_id=project.id,
        source_version_id=source.id,
        idempotency_key=new_id(),
        user_intent="test",
        aspect_ratio="4:3",
        image_size="2K",
    )
    session.add(edit)
    await session.flush()
    return edit.id


async def test_balance_is_zero_with_no_ledger_rows(session: AsyncSession, device_id: str) -> None:
    assert await credits.balance(session, device_id) == 0


async def test_ensure_period_grant_first_grant_uses_signup_reason(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()

    assert await credits.balance(session, device_id) == settings.free_credits_per_month

    row = (
        await session.execute(select(CreditLedger).where(CreditLedger.device_id == device_id))
    ).scalar_one()
    assert row.reason == LedgerReason.SIGNUP_GRANT
    assert row.delta == settings.free_credits_per_month


async def test_ensure_period_grant_is_idempotent_within_a_period(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    await credits.ensure_period_grant(session, device_id, settings, first_grant=False)
    await session.commit()
    # A second attest in the same month must not mint a second grant.
    assert await credits.balance(session, device_id) == settings.free_credits_per_month


async def test_ensure_period_grant_grants_pro_credits_when_subscribed(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    await credits.ensure_period_grant(session, device_id, settings, subscribed=True)
    await session.commit()

    assert await credits.balance(session, device_id) == settings.pro_monthly_grant_credits
    row = (
        await session.execute(select(CreditLedger).where(CreditLedger.device_id == device_id))
    ).scalar_one()
    assert row.reason == LedgerReason.MONTHLY_GRANT
    assert row.delta == settings.pro_monthly_grant_credits


async def test_ensure_period_grant_pro_credits_are_idempotent_within_a_period(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    await credits.ensure_period_grant(session, device_id, settings, subscribed=True)
    await session.commit()
    await credits.ensure_period_grant(session, device_id, settings, subscribed=True)
    await session.commit()

    assert await credits.balance(session, device_id) == settings.pro_monthly_grant_credits


async def test_first_launch_grants_one_credit_once_without_monthly_refill(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    first_launch = settings.model_copy(
        update={"free_signup_credits": 1, "free_credits_per_month": 0}
    )
    await credits.ensure_period_grant(session, device_id, first_launch, first_grant=True)
    await session.commit()
    await credits.ensure_period_grant(session, device_id, first_launch, first_grant=False)
    await session.commit()
    assert await credits.balance(session, device_id) == 1


async def test_debit_for_edit_reduces_balance_by_one(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()

    edit_id = await _make_edit_row(session, device_id, project, original)
    after = await credits.debit_for_edit(session, device_id, edit_id)
    await session.commit()

    assert after == settings.free_credits_per_month - 1
    assert await credits.balance(session, device_id) == after


async def test_two_credit_debit_and_refund_are_exact(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    edit_id = await _make_edit_row(session, device_id, project, original)

    after_debit = await credits.debit_for_edit(session, device_id, edit_id, amount=2)
    await session.commit()
    assert after_debit == settings.free_credits_per_month - 2

    after_refund = await credits.refund_edit(session, device_id, edit_id, amount=2)
    await session.commit()
    assert after_refund == settings.free_credits_per_month


async def test_debit_for_edit_raises_when_balance_is_zero(
    session: AsyncSession, device_id: str
) -> None:
    with pytest.raises(credits.InsufficientCredits):
        await credits.debit_for_edit(session, device_id, new_id())


async def test_debit_for_edit_raises_once_credits_are_exhausted(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()

    for _ in range(settings.free_credits_per_month):
        edit_id = await _make_edit_row(session, device_id, project, original)
        await credits.debit_for_edit(session, device_id, edit_id)
        await session.commit()

    assert await credits.balance(session, device_id) == 0
    with pytest.raises(credits.InsufficientCredits):
        await credits.debit_for_edit(session, device_id, new_id())


async def test_refund_edit_restores_the_balance(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    edit_id = await _make_edit_row(session, device_id, project, original)
    await credits.debit_for_edit(session, device_id, edit_id)
    await session.commit()

    after = await credits.refund_edit(session, device_id, edit_id)
    await session.commit()

    assert after == settings.free_credits_per_month
    assert await credits.balance(session, device_id) == settings.free_credits_per_month


async def test_refund_edit_is_idempotent(
    session: AsyncSession, settings: Settings, device_id: str, project_with_original
) -> None:
    project, original = project_with_original
    await credits.ensure_period_grant(session, device_id, settings, first_grant=True)
    await session.commit()
    edit_id = await _make_edit_row(session, device_id, project, original)
    await credits.debit_for_edit(session, device_id, edit_id)
    await session.commit()

    await credits.refund_edit(session, device_id, edit_id)
    await session.commit()
    await credits.refund_edit(session, device_id, edit_id)
    await session.commit()

    # A retried refund for the same edit must not hand out a second credit.
    assert await credits.balance(session, device_id) == settings.free_credits_per_month


async def test_refund_edit_with_no_prior_debit_still_grants_once(
    session: AsyncSession, device_id: str, project_with_original
) -> None:
    """`_fail` only refunds a debited edit, but `refund_edit` itself has no
    such guard — it is the caller's job. Documented here so a future caller
    cannot assume the ledger will protect against refunding an edit that was
    never charged."""
    project, original = project_with_original
    edit_id = await _make_edit_row(session, device_id, project, original)

    after = await credits.refund_edit(session, device_id, edit_id)
    assert after == 1
    assert await credits.balance(session, device_id) == 1


def test_current_period_format() -> None:
    assert credits.current_period(datetime(2026, 3, 5, tzinfo=UTC)) == "2026-03"
    assert credits.current_period(datetime(2026, 11, 30, tzinfo=UTC)) == "2026-11"


def test_period_end_rolls_over_within_a_year() -> None:
    assert credits.period_end("2026-03") == datetime(2026, 4, 1, tzinfo=UTC)


def test_period_end_rolls_over_into_january() -> None:
    assert credits.period_end("2026-12") == datetime(2027, 1, 1, tzinfo=UTC)


def test_no_credits_error_never_consumes_the_credit() -> None:
    error = credits.no_credits_error()
    assert error.category == ErrorCategory.NO_CREDITS
    assert error.credit == "not_consumed"
    assert error.status_code == 402
