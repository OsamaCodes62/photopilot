"""Verified rewarded-ad attempts.

Revision ID: 0003
Revises: 0002
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ad_attempts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("device_id", sa.String(36), sa.ForeignKey("devices.id"), nullable=False),
        sa.Column("purpose", sa.String(16), nullable=False),
        sa.Column("transaction_id", sa.String(128), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.UniqueConstraint("transaction_id", name="uq_ad_attempt_transaction"),
    )
    op.create_index("ix_ad_attempts_device_id", "ad_attempts", ["device_id"])
    op.create_index("ix_ad_attempt_device_purpose", "ad_attempts", ["device_id", "purpose"])


def downgrade() -> None:
    op.drop_index("ix_ad_attempt_device_purpose", table_name="ad_attempts")
    op.drop_index("ix_ad_attempts_device_id", table_name="ad_attempts")
    op.drop_table("ad_attempts")
