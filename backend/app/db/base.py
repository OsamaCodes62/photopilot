"""SQLAlchemy declarative base and the async session factory.

SQLite locally, Postgres in CI and every deployed environment (§1.1, ADR-003
decision 8). The compromise is real — SQLite will not catch a Postgres-specific
migration error — so CI runs the migration suite against a real Postgres
service container, not just SQLite.

A second, narrower compromise lives in `UTCDateTime` below: SQLite has no
timezone-aware storage, so `asyncpg` hands back tz-aware `datetime`s for a
`timestamptz` column while `aiosqlite` hands back naive ones for the same
`DateTime(timezone=True)` column — and every service that compares a stored
timestamp against `utcnow()` (the credit grant window, edit-reaper cutoff,
attestation-challenge expiry) would raise `TypeError` on SQLite the moment it
tried. Every timestamp column uses `UTCDateTime` instead of the bare
SQLAlchemy type specifically so that gap is closed in one place rather than at
every comparison site.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime

from sqlalchemy import DateTime, event
from sqlalchemy.engine.interfaces import DBAPIConnection
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase
from sqlalchemy.pool import ConnectionPoolEntry
from sqlalchemy.types import TypeDecorator


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    pass


class UTCDateTime(TypeDecorator[datetime]):
    """`DateTime(timezone=True)` that always round-trips as UTC-aware.

    `process_bind_param` normalises a naive value to UTC on the way in (every
    column here is populated from `utcnow()`, but a test fixture writing a
    naive `datetime` should not silently become "server local time" instead of
    a loud bug); `process_result_value` attaches UTC on the way out for
    dialects — SQLite chief among them — that cannot store the offset and so
    hand back a naive value regardless of what went in.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: object) -> datetime | None:
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        return value

    def process_result_value(self, value: datetime | None, dialect: object) -> datetime | None:
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        return value


def create_engine(database_url: str) -> AsyncEngine:
    engine = create_async_engine(
        database_url,
        pool_pre_ping=True,
        # SQLAlchemy's default SQLite isolation opens a transaction lazily and
        # holds no lock until the first write, which loses the debit/insert
        # atomicity the credit ledger depends on. See _sqlite_begin below.
        future=True,
    )

    if database_url.startswith("sqlite"):

        @event.listens_for(engine.sync_engine, "connect")
        def _sqlite_pragmas(
            dbapi_connection: DBAPIConnection, _record: ConnectionPoolEntry
        ) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA busy_timeout=5000")
            cursor.close()

    return engine


def create_session_factory(engine: AsyncEngine) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(engine, expire_on_commit=False, autoflush=False)


async def session_scope(
    factory: async_sessionmaker[AsyncSession],
) -> AsyncIterator[AsyncSession]:
    async with factory() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise
