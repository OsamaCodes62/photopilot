"""Add the async job discriminator for local background removal.

Revision ID: 0012
Revises: 0011
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The server default exists only to backfill existing rows during the
    # add; it is dropped straight after so the column matches the model
    # (which sets the value in Python). Both steps go through
    # `batch_alter_table`, like every other ALTER on an existing table here
    # (see 0009): SQLite has no `ALTER COLUMN ... DROP DEFAULT`, and batch
    # mode rebuilds the table there instead. On Postgres it is a plain ALTER.
    with op.batch_alter_table("edits") as batch_op:
        batch_op.add_column(
            sa.Column("job_type", sa.String(length=32), nullable=False, server_default="ai_edit"),
        )
    with op.batch_alter_table("edits") as batch_op:
        batch_op.alter_column("job_type", server_default=None)


def downgrade() -> None:
    with op.batch_alter_table("edits") as batch_op:
        batch_op.drop_column("job_type")
