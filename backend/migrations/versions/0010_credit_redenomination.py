"""Redenominate every existing credit balance by 10x.

The credit unit was rescaled so one standard edit costs 10 rather than 1
(`Settings.edit_credit_cost_standard`). Prices, grants, pack sizes and the
sign-in bonus all moved by the same factor, so nobody's *purchasing power*
changes — but a balance written before the change is denominated in the old
unit, and against the new prices it would buy a tenth of what its owner paid
for. This scales those balances to match.

It does that the way this ledger is designed to be changed: by APPENDING a
compensating row per owner, never by rewriting history. `credit_ledger` is
append-only and the balance is a projection (`SUM(delta)` —
`services/credits.balance`), so an UPDATE across past rows would destroy the
audit trail *and* leave every historical `balance_after` disagreeing with the
running sum. One `manual_adjustment` row per owner carrying `delta =
9 * balance` takes a balance B to 10B while leaving every prior row exactly
as it was written.

Two deliberate properties:

* **A no-op on an empty or unused database.** Owners are selected by
  `HAVING SUM(delta) > 0`, so a deployment with no real balances yet inserts
  zero rows. The migration is therefore safe to ship without first knowing
  whether production has live users.
* **Non-positive balances are skipped.** There is nothing to scale at zero,
  and a negative balance — which the debit path does not produce, but which a
  manual adjustment could — would be quietly deepened by a blind multiply.

`reason` is the pre-existing `manual_adjustment`, so no enum or check
constraint changes: these rows are precisely what that reason exists for.
`external_ref` is left NULL rather than keyed to the redenomination, because
the partial unique index on `(reason, external_ref)` would then admit only
ONE such row across all owners. Re-running is prevented by Alembic's own
revision bookkeeping instead, and `downgrade` reverses the scaling exactly.

Revision ID: 0010
Revises: 0009
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: The factor every credit-denominated constant moved by.
REDENOMINATION_FACTOR = 10

#: A ULID (26) or uuid (36) — migrations/versions/0001_initial.py's `ID`.
ID = sa.String(36)


def _ledger() -> sa.Table:
    """Just the columns this migration touches.

    Declared locally rather than imported from `app.db.models`, so a later
    change to the model cannot retroactively alter what this migration does.
    """
    return sa.Table(
        "credit_ledger",
        sa.MetaData(),
        sa.Column("id", ID, primary_key=True),
        sa.Column("device_id", ID),
        sa.Column("user_id", ID),
        sa.Column("delta", sa.Integer),
        sa.Column("reason", sa.String(32)),
        sa.Column("balance_after", sa.Integer),
        sa.Column("created_at", sa.DateTime(timezone=True)),
    )


def _rescale(owner_column: str, *, multiply: bool) -> int:
    """Append one adjustment row per owner holding a positive balance.

    `multiply` scales up by `REDENOMINATION_FACTOR`; otherwise it scales back
    down. Returns the number of owners adjusted.
    """
    connection = op.get_bind()
    ledger = _ledger()
    owner = ledger.c[owner_column]
    balance = sa.func.sum(ledger.c.delta)

    owners = connection.execute(
        sa.select(owner, balance.label("balance"))
        .where(owner.is_not(None))
        .group_by(owner)
        .having(balance > 0)
    ).all()

    now = datetime.now(UTC)
    rows = []
    for owner_id, current in owners:
        scaled = current * REDENOMINATION_FACTOR if multiply else current // REDENOMINATION_FACTOR
        if scaled == current:
            continue
        rows.append(
            {
                "id": str(uuid.uuid4()),
                owner_column: owner_id,
                "delta": scaled - current,
                "reason": "manual_adjustment",
                "balance_after": scaled,
                "created_at": now,
            }
        )
    if rows:
        connection.execute(sa.insert(ledger), rows)
    return len(rows)


def upgrade() -> None:
    devices = _rescale("device_id", multiply=True)
    users = _rescale("user_id", multiply=True)
    print(
        f"0010: redenominated {devices} device and {users} user balances (x{REDENOMINATION_FACTOR})"
    )


def downgrade() -> None:
    _rescale("device_id", multiply=False)
    _rescale("user_id", multiply=False)
