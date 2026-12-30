"""The daily spend ceiling.

plan/06-milestone-2-backend.md §7.1 row 4. This is what turns a runaway into an
outage instead of an invoice: past the ceiling the service returns 503 **before
any outbound HTTP request is made**, which is asserted in the test suite by
having respx record zero calls.

The accumulator is `edits.estimated_cost_usd`, summed over the UTC day. Cost is
attributed at enqueue time rather than on completion, deliberately: a thousand
jobs in flight have already committed the money, and a ceiling that only counts
finished work would let all of them through.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import Edit
from app.errors import ApiError, ErrorCategory
from app.logging import get_logger

#: Fractions of the ceiling worth a log line loud enough to alert on (§7.1).
ALERT_FRACTIONS = (0.5, 0.8)


def day_start(now: datetime | None = None) -> datetime:
    moment = now or datetime.now(UTC)
    return moment.replace(hour=0, minute=0, second=0, microsecond=0)


async def spent_today(session: AsyncSession, now: datetime | None = None) -> float:
    result = await session.execute(
        select(func.coalesce(func.sum(Edit.estimated_cost_usd), 0.0)).where(
            Edit.created_at >= day_start(now)
        )
    )
    return float(result.scalar_one())


async def remaining_budget(session: AsyncSession, settings: Settings) -> float:
    """`daily_spend_ceiling_usd` minus what has already been spent today.

    Can be negative — a caller deciding "does my next cost fit" should compare
    against this directly (`estimated_cost_usd <= remaining`), not clamp it
    to zero, since a caller that clamped would treat "$0.03 over" and "$25
    over" as the same fact when they are not.

    Used by `services/edits.py`'s reliability layer to re-check the ceiling
    before *each* fallback attempt, not just once at `create_edit` time
    (ADR-004's Consequences named this gap: a request checked affordable
    against its first-choice model could otherwise become an over-budget one
    purely because a later candidate got tried).
    """
    spent = await spent_today(session)
    return settings.daily_spend_ceiling_usd - spent


async def remaining_budget_for_reattempt(
    session: AsyncSession, settings: Settings, *, already_reserved_usd: float
) -> float:
    """`remaining_budget`, adjusted for an edit whose own estimated cost is
    already counted in today's spend.

    A reliability-layer retry (`services/edits.py:_attempt_candidates`) is
    not a *new* commitment against the ceiling — it is a different candidate
    for a slot `check_ceiling` already approved once, at whatever
    `already_reserved_usd` currently sits on the `Edit` row. Comparing a
    retry candidate's cost against the raw `remaining_budget` would count
    that one edit's slot twice (once as already spent, once again as a new
    cost about to be spent), so this edit's own currently-recorded cost is
    added back before the comparison.
    """
    return await remaining_budget(session, settings) + already_reserved_usd


async def check_ceiling(
    session: AsyncSession, settings: Settings, *, next_cost_usd: float
) -> float:
    """Raise before the provider is touched if this generation would cross the
    ceiling. Returns the day's spend so far.
    """
    spent = await spent_today(session)
    ceiling = settings.daily_spend_ceiling_usd

    if spent + next_cost_usd > ceiling:
        get_logger().error(
            "spend.ceiling_reached",
            spent_usd=round(spent, 4),
            next_cost_usd=round(next_cost_usd, 4),
            ceiling_usd=ceiling,
        )
        # `provider_unavailable`, not a new category: the user sees the same
        # error screen as any other outage, which is the honest description of
        # what has happened to them, and no credit is consumed.
        raise ApiError(
            ErrorCategory.PROVIDER_UNAVAILABLE,
            credit="not_consumed",
            detail=f"daily spend ceiling reached: {spent:.4f}/{ceiling:.2f}",
        )

    for fraction in ALERT_FRACTIONS:
        threshold = ceiling * fraction
        if spent < threshold <= spent + next_cost_usd:
            get_logger().warning(
                "spend.threshold_crossed",
                fraction=fraction,
                spent_usd=round(spent + next_cost_usd, 4),
                ceiling_usd=ceiling,
            )
    return spent


async def safety_blocks_today(
    session: AsyncSession, device_id: str, now: datetime | None = None
) -> int:
    """Content blocks in the last 24 h for one device.

    Refunding a safety block is what §15's copy implies, but an unconditional
    refund is an unlimited free retry loop against a moderation endpoint. So
    they are counted, and generation soft-locks past the limit (§13 decision 4).
    """
    from app.db.models import SafetyBlock

    since = (now or datetime.now(UTC)) - timedelta(hours=24)
    result = await session.execute(
        select(func.count(SafetyBlock.id)).where(
            SafetyBlock.device_id == device_id, SafetyBlock.created_at >= since
        )
    )
    return int(result.scalar_one())


async def check_safety_soft_lock(session: AsyncSession, settings: Settings, device_id: str) -> None:
    blocks = await safety_blocks_today(session, device_id)
    if blocks >= settings.safety_block_daily_limit:
        get_logger().warning("safety.soft_locked", device_id=device_id, blocks_24h=blocks)
        raise ApiError(
            ErrorCategory.RATE_LIMITED,
            credit="not_consumed",
            detail=f"{blocks} safety blocks in 24h",
        )
