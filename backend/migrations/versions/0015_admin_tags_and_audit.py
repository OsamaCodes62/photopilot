"""Operator tags on devices/accounts, and the admin audit trail.

Revision ID: 0015
Revises: 0014
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "admin_tags",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("owner_kind", sa.String(8), nullable=False),
        sa.Column("owner_id", sa.String(36), nullable=False),
        sa.Column("label", sa.String(32), nullable=False),
        sa.Column("note", sa.String(280), nullable=True),
        sa.Column("created_by", sa.String(160), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("owner_kind", "owner_id", "label", name="uq_admin_tag_owner_label"),
    )
    op.create_index("ix_admin_tags_owner", "admin_tags", ["owner_kind", "owner_id"])

    op.create_table(
        "admin_audit_events",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("actor", sa.String(160), nullable=False),
        sa.Column("action", sa.String(32), nullable=False),
        sa.Column("owner_kind", sa.String(8), nullable=False),
        sa.Column("owner_id", sa.String(36), nullable=False),
        sa.Column("delta", sa.Integer(), nullable=True),
        sa.Column("detail", sa.String(280), nullable=True),
        sa.Column("ledger_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_admin_audit_owner_created",
        "admin_audit_events",
        ["owner_kind", "owner_id", "created_at"],
    )
    op.create_index("ix_admin_audit_created", "admin_audit_events", ["created_at"])


def downgrade() -> None:
    op.drop_index("ix_admin_audit_created", table_name="admin_audit_events")
    op.drop_index("ix_admin_audit_owner_created", table_name="admin_audit_events")
    op.drop_table("admin_audit_events")
    op.drop_index("ix_admin_tags_owner", table_name="admin_tags")
    op.drop_table("admin_tags")
