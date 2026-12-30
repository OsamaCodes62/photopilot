"""Record whether a device is a simulator, and its model and OS version.

Revision ID: 0017
Revises: 0016
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("devices", sa.Column("is_simulator", sa.Boolean(), nullable=True))
    op.add_column("devices", sa.Column("model", sa.String(64), nullable=True))
    op.add_column("devices", sa.Column("os_version", sa.String(32), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("devices") as batch:
        batch.drop_column("os_version")
        batch.drop_column("model")
        batch.drop_column("is_simulator")
