"""The credit ledger.

plan/04-data-model.md §8.1 and plan/06-milestone-2-backend.md §7.3. The ledger
is append-only and the balance is a projection — `select coalesce(sum(delta),0)`
— never a mutable integer on the device row, because a cached balance and a
ledger eventually disagree and the design's error copy ("No edit was used — 7
edits left") is only truthful if the debit and the job outcome share one
transaction.

Nothing here commits. Every function takes a session and leaves the transaction
open, so the caller can put the debit and the `edits` insert in the same unit of
work. That is the whole point of the module.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import CreditLedger, Device, LedgerReason, User
from app.errors import ApiError, ErrorCategory
from app.ids import new_id


@dataclass(frozen=True, slots=True)
class CreditOwner:
    """Exactly one of `device_id` / `user_id` — the ledger's owner column
    pair, given a name so call sites read as "whose balance" rather than as
    two positional strings that are easy to swap.

    Accounts spec decision #1: `device_id` before anyone has signed in,
    `user_id` from the moment they have. Every public function below accepts
    either this or a bare device id string (treated as `CreditOwner(device_id=...)`)
    so every call site that predates accounts keeps compiling unchanged.
    """

    device_id: str | None = None
    user_id: str | None = None

    def __post_init__(self) -> None:
        if bool(self.device_id) == bool(self.user_id):
            raise ValueError("CreditOwner needs exactly one of device_id or user_id")


def _coerce(owner: CreditOwner | str) -> CreditOwner:
    return owner if isinstance(owner, CreditOwner) else CreditOwner(device_id=owner)


def _owner_clause(owner: CreditOwner) -> ColumnElement[bool]:
    if owner.user_id is not None:
        return CreditLedger.user_id == owner.user_id
    return CreditLedger.device_id == owner.device_id


async def _lock_owner(session: AsyncSession, owner: CreditOwner) -> None:
    """Serialise concurrent debits for one owner — see the module-level note
    on `_lock_device`'s original SQLite exemption, which still applies."""
    if session.bind is not None and session.bind.dialect.name == "sqlite":
        return
    if owner.user_id is not None:
        await session.execute(select(User.id).where(User.id == owner.user_id).with_for_update())
    else:
        await session.execute(
            select(Device.id).where(Device.id == owner.device_id).with_for_update()
        )


async def lock_owner(session: AsyncSession, owner: CreditOwner | str) -> None:
    """Public form of `_lock_owner`, for writers outside this module that
    compute a `balance_after` (operator adjustments) and so need the same
    serialisation a debit gets."""
    await _lock_owner(session, _coerce(owner))


class InsufficientCredits(Exception):
    """Raised rather than returned so a caller cannot forget to check."""


def current_period(now: datetime | None = None, cadence: str = "monthly") -> str:
    """The grant-period key for `cadence`, used as the `(owner, grant_period)`
    idempotency key AND as the thing a rollover is measured against.

    The cadence has to match the product's real billing period. Granting a
    yearly subscriber on a monthly key hands them their whole yearly
    allowance twelve times a year — see `Settings.grant_cadence_for_product`.

    The four shapes are deliberately distinguishable from each other on
    sight, so a `grant_period` value in the database says what kind of
    period it was without needing its product:

        weekly     2026-W38   (ISO week, so it never splits a week across
                               a month boundary the way a naive /7 would)
        monthly    2026-09
        quarterly  2026-Q3
        yearly     2026
    """
    moment = now or datetime.now(UTC)
    if cadence == "weekly":
        iso = moment.isocalendar()
        return f"{iso.year:04d}-W{iso.week:02d}"
    if cadence == "quarterly":
        return f"{moment.year:04d}-Q{(moment.month - 1) // 3 + 1}"
    if cadence == "yearly":
        return f"{moment.year:04d}"
    return f"{moment.year:04d}-{moment.month:02d}"


def period_end(period: str) -> datetime:
    """The instant the given grant period rolls over — `GET /me`'s
    `resets_at`, and therefore the moment the balance is wiped.

    Parses whichever of the four shapes `current_period` produced.
    """
    if "-W" in period:
        year, week = (int(part) for part in period.split("-W"))
        # ISO weeks start Monday; the period ends at the start of the next.
        return datetime.fromisocalendar(year, week, 1).replace(tzinfo=UTC) + timedelta(days=7)
    if "-Q" in period:
        year, quarter = (int(part) for part in period.split("-Q"))
        return (
            datetime(year + 1, 1, 1, tzinfo=UTC)
            if quarter == 4
            else datetime(year, quarter * 3 + 1, 1, tzinfo=UTC)
        )
    if "-" not in period:
        return datetime(int(period) + 1, 1, 1, tzinfo=UTC)
    year, month = (int(part) for part in period.split("-"))
    return (
        datetime(year + 1, 1, 1, tzinfo=UTC)
        if month == 12
        else datetime(year, month + 1, 1, tzinfo=UTC)
    )


async def balance(session: AsyncSession, owner: CreditOwner | str) -> int:
    owner = _coerce(owner)
    result = await session.execute(
        select(func.coalesce(func.sum(CreditLedger.delta), 0)).where(_owner_clause(owner))
    )
    return int(result.scalar_one())


async def ensure_period_grant(
    session: AsyncSession,
    owner: CreditOwner | str,
    settings: Settings,
    *,
    subscribed: bool = False,
    first_grant: bool = False,
    subscription_product_id: str | None = None,
) -> None:
    """Grant this period's free (or, for a subscriber, Pro) credits, at most once.

    Idempotency is the database's job: `uq_ledger_device_grant_period` /
    `uq_ledger_user_grant_period` means a concurrent second call raises
    `IntegrityError` instead of granting twice. `subscribed` and the
    non-subscribed recurring grant are mutually exclusive branches of the
    same `(owner, grant_period)` key — an owner is never both in the same
    call, so they never race for that constraint even though both use the
    plain `"YYYY-MM"` period string (plan/16 §5.1: no separate prefix, no
    schema change).

    `subscription_product_id` selects *how much* the subscribed branch grants
    — plan/16 §5's `photopilot_pro_monthly` / `_quarterly` / `_yearly` each
    carry their own amount (`Settings.pro_grant_credits_for_product`). It is
    optional and defaults to the monthly amount for a caller (`GET /me`,
    device attestation) that only knows the owner is subscribed, not which
    product; `services.purchases.sync_purchases` is the one caller that
    always has RevenueCat's subscriber snapshot in hand and passes it.
    """
    owner = _coerce(owner)
    #: Recurring allowances do not roll over (ADR-003 A5); the signup grant
    #: is not recurring and never triggers a wipe.
    recurring = not first_grant
    if first_grant:
        period = current_period() if settings.free_credits_per_month > 0 else "signup"
        delta = settings.free_signup_credits
    elif subscribed:
        delta = settings.pro_grant_credits_for_product(subscription_product_id)
        if delta <= 0:
            return
        period = current_period(cadence=settings.grant_cadence_for_product(subscription_product_id))
    else:
        # The first-launch tier has no recurring monthly grant.
        if settings.free_credits_per_month <= 0:
            return
        period = current_period()
        delta = settings.free_credits_per_month
    existing = await session.execute(
        select(CreditLedger.id).where(_owner_clause(owner), CreditLedger.grant_period == period)
    )
    if existing.scalar_one_or_none() is not None:
        return

    reason = LedgerReason.SIGNUP_GRANT if first_grant else LedgerReason.MONTHLY_GRANT
    savepoint = await session.begin_nested()
    try:
        running = await balance(session, owner)
        if recurring and running > 0:
            # ADR-003 A5: an allowance is for its period and does not carry
            # forward. The ledger is append-only, so "reset" is a compensating
            # row that takes the balance to zero, not an UPDATE over history —
            # the expiry stays visible and auditable alongside what it wiped.
            #
            # It carries no `grant_period`: that column is unique per owner and
            # period, and the grant row below is the one that claims it.
            session.add(
                CreditLedger(
                    id=new_id(),
                    device_id=owner.device_id,
                    user_id=owner.user_id,
                    delta=-running,
                    reason=LedgerReason.GRANT_EXPIRY,
                    balance_after=0,
                )
            )
            running = 0
        session.add(
            CreditLedger(
                id=new_id(),
                device_id=owner.device_id,
                user_id=owner.user_id,
                delta=delta,
                reason=reason,
                grant_period=period,
                balance_after=running + delta,
            )
        )
        await savepoint.commit()
    except IntegrityError:
        # Another request granted the same period between the check and the
        # insert. That is the constraint doing its job, not an error.
        await savepoint.rollback()


async def debit_for_edit(
    session: AsyncSession, owner: CreditOwner | str, edit_id: str, *, amount: int = 1
) -> int:
    """Take ``amount`` credits for an edit. Returns the balance after debit.

    Raises `InsufficientCredits` when there is nothing to take — the caller
    turns that into a 402 and the client routes to the paywall without ever
    rendering an error screen.
    """
    owner = _coerce(owner)
    await _lock_owner(session, owner)
    remaining = await balance(session, owner)
    if amount < 1:
        raise ValueError("amount must be positive")
    if remaining < amount:
        raise InsufficientCredits

    after = remaining - amount
    session.add(
        CreditLedger(
            id=new_id(),
            device_id=owner.device_id,
            user_id=owner.user_id,
            delta=-amount,
            reason=LedgerReason.EDIT_DEBIT,
            edit_id=edit_id,
            balance_after=after,
        )
    )
    await session.flush()
    return after


async def refund_edit(
    session: AsyncSession, owner: CreditOwner | str, edit_id: str, *, amount: int = 1
) -> int:
    """Return ``amount`` credits after a terminal failure.

    Idempotent by `uq_credit_ledger_one_per_edit`: a retry of the refund path
    hits the constraint rather than handing out a second credit. `owner` must
    be whoever actually paid the original debit (`Edit.credit_owner_user_id`
    if set, else the edit's `device_id`) — refunding the wrong owner would
    silently move a credit to an account that never spent it.
    """
    owner = _coerce(owner)
    await _lock_owner(session, owner)
    existing = await session.execute(
        select(CreditLedger.id).where(
            CreditLedger.edit_id == edit_id,
            CreditLedger.reason == LedgerReason.EDIT_REFUND,
        )
    )
    if existing.scalar_one_or_none() is not None:
        return await balance(session, owner)

    if amount < 1:
        raise ValueError("amount must be positive")
    after = await balance(session, owner) + amount
    savepoint = await session.begin_nested()
    try:
        session.add(
            CreditLedger(
                id=new_id(),
                device_id=owner.device_id,
                user_id=owner.user_id,
                delta=amount,
                reason=LedgerReason.EDIT_REFUND,
                edit_id=edit_id,
                balance_after=after,
            )
        )
        await savepoint.commit()
    except IntegrityError:
        await savepoint.rollback()
        return await balance(session, owner)
    return after


def no_credits_error() -> ApiError:
    """402 with no screen: the client routes to the paywall (§6.4)."""
    return ApiError(ErrorCategory.NO_CREDITS, credit="not_consumed", detail="balance exhausted")
