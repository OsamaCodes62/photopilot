"""Add in-app AI-generated-content reports.

Revision ID: 0008
Revises: 0007
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "generated_content_reports",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("device_id", sa.String(36), nullable=False),
        sa.Column("version_id", sa.String(36), nullable=False),
        sa.Column("category", sa.String(32), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["device_id"], ["devices.id"]),
        sa.ForeignKeyConstraint(["version_id"], ["versions.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("device_id", "version_id", name="uq_report_device_version"),
    )
    op.create_index(
        "ix_generated_content_reports_created", "generated_content_reports", ["created_at"]
    )
    op.create_index(
        "ix_generated_content_reports_device_id", "generated_content_reports", ["device_id"]
    )
    op.create_index(
        "ix_generated_content_reports_version_id", "generated_content_reports", ["version_id"]
    )


def downgrade() -> None:
    op.drop_index("ix_generated_content_reports_version_id", table_name="generated_content_reports")
    op.drop_index("ix_generated_content_reports_device_id", table_name="generated_content_reports")
    op.drop_index("ix_generated_content_reports_created", table_name="generated_content_reports")
    op.drop_table("generated_content_reports")
