"""Explicit generation quality and variable credit cost.

Revision ID: 0007
Revises: 0006
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "edits",
        sa.Column("quality", sa.String(16), nullable=False, server_default="standard"),
    )
    op.add_column(
        "edits",
        sa.Column("credit_cost", sa.Integer(), nullable=False, server_default="1"),
    )


def downgrade() -> None:
    op.drop_column("edits", "credit_cost")
    op.drop_column("edits", "quality")
