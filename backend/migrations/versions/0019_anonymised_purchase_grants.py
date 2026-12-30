"""Let account deletion anonymise purchase grants instead of failing.

A purchase grant is a financial record, and its id is the store transaction id
that stops a replayed receipt crediting twice, so deleting an account keeps the
row and severs its owner — the same treatment the credit ledger already gets.
The old constraint required an owner, which made that impossible.

Revision ID: 0019
Revises: 0018
"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0019"
down_revision: str | None = "0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("purchase_grants") as batch_op:
        batch_op.drop_constraint("ck_purchase_grant_single_owner", type_="check")
        batch_op.create_check_constraint(
            "ck_purchase_grant_single_owner",
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL)",
        )


def downgrade() -> None:
    # Anonymised rows have no owner to restore; they cannot satisfy the old
    # constraint, so they go.
    op.execute("DELETE FROM purchase_grants WHERE device_id IS NULL AND user_id IS NULL")
    with op.batch_alter_table("purchase_grants") as batch_op:
        batch_op.drop_constraint("ck_purchase_grant_single_owner", type_="check")
        batch_op.create_check_constraint(
            "ck_purchase_grant_single_owner",
            "NOT (device_id IS NOT NULL AND user_id IS NOT NULL) "
            "AND (device_id IS NOT NULL OR user_id IS NOT NULL)",
        )
