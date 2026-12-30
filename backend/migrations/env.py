"""Alembic's entry point.

Two things here are load-bearing rather than boilerplate.

The URL comes from `get_settings().database_url` and from nowhere else. The
same process runs SQLite locally and Postgres in CI and deployment (§1.1), and
a migration that reads its target from a second source is a migration that will
one day be applied to the wrong database.

`render_as_batch` is on under SQLite. SQLite cannot `ALTER TABLE ... DROP
COLUMN` or alter a constraint, so without batch mode the first migration that
narrows a column wedges every local checkout while passing in CI against
Postgres — the exact asymmetry §1.1 warns the compromise will produce.
"""

from __future__ import annotations

import asyncio
from logging.config import fileConfig
from typing import Any

from alembic import context
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

import app.db.models  # noqa: F401  — imported so every table registers on Base.metadata
from app.config import get_settings
from app.db.base import Base

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata

_database_url = get_settings().database_url
_is_sqlite = _database_url.startswith("sqlite")


def _configure(**kwargs: Any) -> None:
    context.configure(
        target_metadata=target_metadata,
        render_as_batch=_is_sqlite,
        compare_type=True,
        compare_server_default=True,
        **kwargs,
    )


def run_migrations_offline() -> None:
    """Emit SQL to stdout without a connection — how a deploy gets a reviewable diff."""
    _configure(url=_database_url, literal_binds=True, dialect_opts={"paramstyle": "named"})
    with context.begin_transaction():
        context.run_migrations()


def _run_migrations(connection: Connection) -> None:
    _configure(connection=connection)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    """Both configured drivers are async, so there is no sync path to fall back to."""
    engine = create_async_engine(_database_url, poolclass=NullPool)
    try:
        async with engine.connect() as connection:
            await connection.run_sync(_run_migrations)
    finally:
        await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
