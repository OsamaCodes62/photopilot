"""Recurring allowances renew on their product's own boundary, and do not
roll over.

Two rules, both ADR-003 A5:

1. **Cadence follows the product.** A weekly plan renews weekly, a yearly
   plan yearly. Before this existed every tier was granted on a monthly key,
   which handed a yearly subscriber their entire yearly allowance twelve
   times a year — the bug the `subscription_product_id` column exists to
   close.
2. **Nothing carries forward.** A new period wipes whatever is left, from
   ANY source — unspent allowance, bought packs, ad rewards, the sign-in
   bonus. The wipe is an appended compensating row, never an UPDATE, because
   the ledger is append-only.
"""

from __future__ import annotations

from datetime import UTC, datetime

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import CreditLedger, LedgerReason
from app.ids import new_id
from app.services import credits


def test_each_cadence_produces_its_own_distinguishable_period_key() -> None:
    moment = datetime(2026, 9, 21, 12, 0, tzinfo=UTC)
    assert credits.current_period(moment, cadence="weekly") == "2026-W39"
    assert credits.current_period(moment, cadence="monthly") == "2026-09"
    assert credits.current_period(moment, cadence="quarterly") == "2026-Q3"
    assert credits.current_period(moment, cadence="yearly") == "2026"
    # Default stays monthly for every caller that predates cadences.
    assert credits.current_period(moment) == "2026-09"


@pytest.mark.parametrize(
    ("period", "expected"),
    [
        ("2026-W39", datetime(2026, 9, 28, tzinfo=UTC)),
        ("2026-09", datetime(2026, 10, 1, tzinfo=UTC)),
        ("2026-12", datetime(2027, 1, 1, tzinfo=UTC)),
        ("2026-Q3", datetime(2026, 10, 1, tzinfo=UTC)),
        ("2026-Q4", datetime(2027, 1, 1, tzinfo=UTC)),
        ("2026", datetime(2027, 1, 1, tzinfo=UTC)),
    ],
)
def test_period_end_parses_every_shape_current_period_emits(
    period: str, expected: datetime
) -> None:
    assert credits.period_end(period) == expected


def test_cadence_and_amount_both_follow_the_product(settings: Settings) -> None:
    """The pairing that was wrong: a yearly product must not renew monthly."""
    for attr, cadence, amount in [
        ("revenuecat_pro_weekly_id", "weekly", settings.pro_weekly_grant_credits),
        ("revenuecat_pro_monthly_id", "monthly", settings.pro_monthly_grant_credits),
        ("revenuecat_pro_quarterly_id", "quarterly", settings.pro_quarterly_grant_credits),
        ("revenuecat_pro_yearly_id", "yearly", settings.pro_yearly_grant_credits),
    ]:
        product_id = getattr(settings, attr)
        assert settings.grant_cadence_for_product(product_id) == cadence
        assert settings.pro_grant_credits_for_product(product_id) == amount
    # An unknown/absent product falls back to monthly on BOTH axes.
    assert settings.grant_cadence_for_product(None) == "monthly"
    assert settings.pro_grant_credits_for_product(None) == settings.pro_monthly_grant_credits


async def _seed(session: AsyncSession, device_id: str, delta: int, reason: LedgerReason) -> None:
    session.add(
        CreditLedger(
            id=new_id(),
            device_id=device_id,
            delta=delta,
            reason=reason,
            balance_after=await credits.balance(session, device_id) + delta,
        )
    )
    await session.flush()


@pytest.mark.asyncio
async def test_a_new_period_wipes_everything_including_bought_credits(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    """The deliberate, user-visible consequence of "credits do not roll
    over, whatever their source" — a bought pack does not survive the next
    allowance."""
    await _seed(session, device_id, settings.credit_pack_20_credits, LedgerReason.PURCHASE_GRANT)
    await _seed(session, device_id, settings.signin_bonus_credits, LedgerReason.SIGNUP_BONUS)
    before = await credits.balance(session, device_id)
    assert before > 0

    await credits.ensure_period_grant(
        session,
        device_id,
        settings,
        subscribed=True,
        subscription_product_id=settings.revenuecat_pro_monthly_id,
    )
    await session.flush()

    # Exactly one period's allowance — not allowance + pack + bonus.
    assert await credits.balance(session, device_id) == settings.pro_monthly_grant_credits


@pytest.mark.asyncio
async def test_the_wipe_is_appended_not_an_update_over_history(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    await _seed(session, device_id, 55, LedgerReason.PURCHASE_GRANT)
    await credits.ensure_period_grant(
        session,
        device_id,
        settings,
        subscribed=True,
        subscription_product_id=settings.revenuecat_pro_monthly_id,
    )
    await session.flush()

    rows = (
        await session.execute(
            select(CreditLedger.delta, CreditLedger.reason).where(
                CreditLedger.device_id == device_id
            )
        )
    ).all()
    # The original +55 is still there, untouched, next to the -55 that wiped it.
    assert (55, LedgerReason.PURCHASE_GRANT) in [(d, r) for d, r in rows]
    assert (-55, LedgerReason.GRANT_EXPIRY) in [(d, r) for d, r in rows]
    # And the projection still equals the sum of every row.
    total = (
        await session.execute(
            select(func.coalesce(func.sum(CreditLedger.delta), 0)).where(
                CreditLedger.device_id == device_id
            )
        )
    ).scalar_one()
    assert total == settings.pro_monthly_grant_credits


@pytest.mark.asyncio
async def test_a_second_call_in_the_same_period_neither_regrants_nor_rewipes(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    """`GET /me` runs this on every poll — it must be inert once the period's
    grant has landed, or a subscriber's balance would reset to full on every
    single request and spending would be impossible."""
    for _ in range(3):
        await credits.ensure_period_grant(
            session,
            device_id,
            settings,
            subscribed=True,
            subscription_product_id=settings.revenuecat_pro_monthly_id,
        )
        await session.flush()
    assert await credits.balance(session, device_id) == settings.pro_monthly_grant_credits

    # Spending then re-polling must NOT top the balance back up. Written
    # straight to the ledger rather than through `debit_for_edit`, which
    # needs a real `edits` row for its foreign key — the balance arithmetic
    # is what is under test here, not the debit path.
    await _seed(session, device_id, -settings.edit_credit_cost_standard, LedgerReason.EDIT_DEBIT)
    spent = await credits.balance(session, device_id)
    await credits.ensure_period_grant(
        session,
        device_id,
        settings,
        subscribed=True,
        subscription_product_id=settings.revenuecat_pro_monthly_id,
    )
    await session.flush()
    assert await credits.balance(session, device_id) == spent


@pytest.mark.asyncio
async def test_a_yearly_subscriber_is_granted_once_a_year_not_once_a_month(
    session: AsyncSession, settings: Settings, device_id: str
) -> None:
    """The regression this whole cadence change exists to prevent."""
    yearly = settings.revenuecat_pro_yearly_id
    await credits.ensure_period_grant(
        session, device_id, settings, subscribed=True, subscription_product_id=yearly
    )
    await session.flush()

    granted = (
        (
            await session.execute(
                select(CreditLedger.grant_period).where(
                    CreditLedger.device_id == device_id,
                    CreditLedger.grant_period.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    # A bare year, so next month's call finds the SAME key already claimed.
    assert granted == [str(datetime.now(UTC).year)]
    assert await credits.balance(session, device_id) == settings.pro_yearly_grant_credits
