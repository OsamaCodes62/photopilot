"""Add user-supplied reference photographs to an edit.

Revision ID: 0013
Revises: 0012
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Nullable with no server default: NULL and [] both read as "no
    # references", so existing rows need no backfill. JSON rather than a join
    # table because the list is read once, whole, by the background task that
    # runs the edit — see Edit.reference_asset_ids.
    op.add_column("edits", sa.Column("reference_asset_ids", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("edits", "reference_asset_ids")
