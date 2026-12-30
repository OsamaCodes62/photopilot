"""Revoke privileges inherited through PostgreSQL's PUBLIC role.

Every login role is implicitly a member of PUBLIC. Revoking only from
Supabase's anon and authenticated roles therefore leaves schema USAGE and the
default EXECUTE grant on functions inherited from PUBLIC.

Revision ID: 0006
Revises: 0005
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006"
down_revision: str | None = "0005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    roles = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT to_regrole('anon') IS NOT NULL, to_regrole('authenticated') IS NOT NULL"
            )
        )
        .one()
    )
    if not bool(roles[0] and roles[1]):
        return

    op.execute("REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC, anon, authenticated")
    op.execute(
        "REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON TABLES FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON SEQUENCES FROM PUBLIC, anon, authenticated"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON FUNCTIONS FROM PUBLIC, anon, authenticated"
    )


def downgrade() -> None:
    # Access revocation is intentionally sticky: rolling back application
    # schema must not silently expose it to browser-facing database roles.
    pass
