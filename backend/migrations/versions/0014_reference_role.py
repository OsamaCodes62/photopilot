"""Record how an edit's reference photographs are used.

Revision ID: 0014
Revises: 0013
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # NOT NULL with a server default, so every existing row reads as "style"
    # — what every edit before this column meant — with no backfill. The
    # default stays: SQLite cannot drop one without a table rebuild (see
    # 0012), and "style" is the right answer for any writer that omits it.
    op.add_column(
        "edits",
        sa.Column("reference_role", sa.String(16), nullable=False, server_default="style"),
    )


def downgrade() -> None:
    with op.batch_alter_table("edits") as batch:
        batch.drop_column("reference_role")
