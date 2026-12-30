"""Lock down Supabase Data API access to the backend-owned schema.

PhotoPilot clients call the Railway API and never access Postgres through the
Supabase Data API.  Supabase exposes ``public`` by default, so the database
must deny its browser-facing roles even if a future platform default grants
them table privileges.  RLS without policies provides a second, independent
deny layer.

Revision ID: 0005
Revises: 0004
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005"
down_revision: str | None = "0004"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _is_postgresql() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def _has_supabase_client_roles() -> bool:
    row = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT to_regrole('anon') IS NOT NULL, to_regrole('authenticated') IS NOT NULL"
            )
        )
        .one()
    )
    return bool(row[0] and row[1])


def upgrade() -> None:
    if not _is_postgresql():
        return

    # Include alembic_version as well as application tables: every table in an
    # exposed schema should have RLS enabled, even when clients have no grants.
    op.execute(
        """
        DO $lockdown$
        DECLARE
            table_name text;
        BEGIN
            FOR table_name IN
                SELECT tablename FROM pg_tables WHERE schemaname = 'public'
            LOOP
                EXECUTE format(
                    'ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',
                    table_name
                );
            END LOOP;
        END
        $lockdown$;
        """
    )
    if not _has_supabase_client_roles():
        return

    op.execute("REVOKE ALL PRIVILEGES ON SCHEMA public FROM anon, authenticated")
    op.execute("REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM anon, authenticated")
    op.execute("REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated")
    op.execute("REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated")
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON TABLES FROM anon, authenticated"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON SEQUENCES FROM anon, authenticated"
    )
    op.execute(
        "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public "
        "REVOKE ALL PRIVILEGES ON FUNCTIONS FROM anon, authenticated"
    )


def downgrade() -> None:
    if not _is_postgresql():
        return

    # Keep grants revoked on rollback. Re-granting Data API access would turn a
    # schema rollback into a security boundary change. The application tables
    # are still owned and fully usable by the backend's database role.
    op.execute(
        """
        DO $lockdown$
        DECLARE
            table_name text;
        BEGIN
            FOR table_name IN
                SELECT tablename FROM pg_tables WHERE schemaname = 'public'
            LOOP
                EXECUTE format(
                    'ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY',
                    table_name
                );
            END LOOP;
        END
        $lockdown$;
        """
    )
