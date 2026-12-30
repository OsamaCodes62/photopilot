"""Store-verified credit packs and subscription expiry.

Revision ID: 0004
Revises: 0003
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("devices", sa.Column("subscription_expires_at", sa.DateTime(timezone=True)))
    op.create_table(
        "purchase_grants",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("device_id", sa.String(36), sa.ForeignKey("devices.id"), nullable=False),
        sa.Column("product_id", sa.String(128), nullable=False),
        sa.Column("credits", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_purchase_grants_device_id", "purchase_grants", ["device_id"])


def downgrade() -> None:
    op.drop_index("ix_purchase_grants_device_id", table_name="purchase_grants")
    op.drop_table("purchase_grants")
    op.drop_column("devices", "subscription_expires_at")
