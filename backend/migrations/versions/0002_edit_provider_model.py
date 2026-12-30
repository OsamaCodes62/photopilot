"""edits.provider_model

ADR-004: the router picks a specific model per edit, not just a provider
family, so the row that records the job needs to remember which model ran —
`Version.provider_model` already exists for exactly this on the result side;
`edits` never had it because until this ADR every edit ran whichever single
model `Settings.gemini_model` named, and reading that setting back was enough.

Revision ID: 0002
Revises: 0001
Create Date: 2026-09-10

"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("edits", sa.Column("provider_model", sa.String(64), nullable=True))


def downgrade() -> None:
    op.drop_column("edits", "provider_model")
