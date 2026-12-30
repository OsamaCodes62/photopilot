"""The migration and the models must describe the same database.

`migrations/versions/0001_initial.py` is hand-written against `app/db/models.py`
(deliberately — autogenerate diffs the models against whatever database is
lying around, and a stale local file produces a migration that is correct for
nobody). The cost of that choice is that the two can drift silently: every test
in this suite builds its schema from `Base.metadata`, so a column that exists
in the models and not in the migration is invisible until a real deployment
runs `alembic upgrade head` and then 500s on the first insert.

This test closes that gap the only way it can be closed — apply the real
migration to a real database and compare the result against the models.

It runs Alembic in a subprocess rather than in-process because `migrations/env.py`
drives an async engine with `asyncio.run`, which cannot be nested inside the
event loop pytest-asyncio is already running.

Every test here runs against SQLite always, and against Postgres too whenever
one is reachable at localhost:5432 — the `dialect` fixture below skips the
Postgres parametrization with an explanatory message otherwise, it does not
fail the suite. This matters because SQLite silently accepts things Postgres
does not: it ignores declared `VARCHAR` widths entirely (§1.1's own history —
two production bugs were exactly this, an over-long value that passed every
SQLite-backed test and then 500'd on Postgres) and is far more permissive
about partial-index DDL. Bring a matching Postgres up locally with:

    docker run --rm -d --name photopilot-test-postgres \\
      -e POSTGRES_USER=photopilot -e POSTGRES_PASSWORD=photopilot \\
      -e POSTGRES_DB=photopilot_ci -p 5432:5432 postgres:17-alpine

Same image and credentials `.github/workflows/ci.yml`'s `postgres` service
container uses, and CI's own `pytest` step already runs with that container up
the whole job (see that file's comment on why `PHOTOPILOT_DATABASE_URL` isn't
set job-wide) — so once `backend/` is committed and this workflow runs for
real, the Postgres parametrization here starts exercising automatically, no
workflow change required. Until then this only ever ran against SQLite; see
OPEN-ITEMS.md.
"""

from __future__ import annotations

import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import pytest
from sqlalchemy import create_engine, inspect

from app.db.base import Base

BACKEND = Path(__file__).resolve().parent.parent

# Must match .github/workflows/ci.yml's `postgres` service exactly, so a
# green run here predicts a green run there and vice versa.
_POSTGRES_ASYNC_URL = "postgresql+asyncpg://photopilot:photopilot@localhost:5432/photopilot_ci"
# `+asyncpg` above is what migrations/env.py needs (its engine is async-only).
# This file's own `inspect()` calls use plain sync SQLAlchemy, which asyncpg
# cannot drive — `psycopg` (a dev-only dependency, the running app never
# imports it) is the sync driver for exactly that reason.
_POSTGRES_SYNC_URL = "postgresql+psycopg://photopilot:photopilot@localhost:5432/photopilot_ci"


def _postgres_reachable() -> bool:
    try:
        engine = create_engine(_POSTGRES_SYNC_URL)
        try:
            with engine.connect():
                return True
        finally:
            engine.dispose()
    except Exception:  # any failure means "skip this parametrization", not "crash collection"
        return False


def _alembic(command: list[str], db_url: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "alembic", *command],
        cwd=BACKEND,
        env={
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "PHOTOPILOT_ENV": "ci",
            "PHOTOPILOT_PROVIDER": "mock",
            "PHOTOPILOT_DATABASE_URL": db_url,
            "VIRTUAL_ENV": str(BACKEND / ".venv"),
        },
        capture_output=True,
        text=True,
        check=False,
    )


@dataclass(frozen=True)
class Dialect:
    """One database to run the exact same migration checks against.

    Two URLs because the two things this file does each need a different
    driver: `async_url` drives Alembic itself (env.py's engine is async-only),
    `sync_url` drives this file's own `inspect()` reflection calls (plain
    sync SQLAlchemy, no asyncio to bridge for a one-shot schema read)."""

    id: str
    async_url: str
    sync_url: str


@pytest.fixture(params=["sqlite", "postgres"])
def dialect(request: pytest.FixtureRequest, tmp_path: Path) -> Dialect:
    if request.param == "postgres":
        if not _postgres_reachable():
            pytest.skip(
                "Postgres not reachable at localhost:5432 — SQLite alone will not "
                "catch a VARCHAR-width or partial-index error. Bring one up with: "
                "docker run --rm -d --name photopilot-test-postgres "
                "-e POSTGRES_USER=photopilot -e POSTGRES_PASSWORD=photopilot "
                "-e POSTGRES_DB=photopilot_ci -p 5432:5432 postgres:17-alpine"
            )
        return Dialect(id="postgres", async_url=_POSTGRES_ASYNC_URL, sync_url=_POSTGRES_SYNC_URL)
    path = tmp_path / "migrated.db"
    return Dialect(
        id="sqlite", async_url=f"sqlite+aiosqlite:///{path}", sync_url=f"sqlite:///{path}"
    )


@pytest.fixture
def migrated_db(dialect: Dialect) -> Dialect:
    """A database built by the migration, not by `create_all`.

    The Postgres case runs `upgrade head` against the same persistent
    `photopilot_ci` database every test in this file shares (there is no
    cheap per-test "create a fresh Postgres database" the way `tmp_path`
    gives SQLite a fresh file) — safe because `upgrade head` against a
    database already at head is a no-op, and every test's own fixture setup
    re-asserts head before that test's assertions run, regardless of what an
    earlier test in the file left behind."""
    result = _alembic(["upgrade", "head"], dialect.async_url)
    assert result.returncode == 0, (
        f"[{dialect.id}] upgrade head failed:\n{result.stdout}\n{result.stderr}"
    )
    return dialect


def test_migration_matches_the_models_column_for_column(migrated_db: Dialect) -> None:
    engine = create_engine(migrated_db.sync_url)
    try:
        inspector = inspect(engine)
        migrated = {
            table: {column["name"] for column in inspector.get_columns(table)}
            for table in inspector.get_table_names()
        }
    finally:
        engine.dispose()

    declared = {
        table.name: {c.name for c in table.columns} for table in Base.metadata.sorted_tables
    }

    missing_tables = set(declared) - set(migrated)
    assert not missing_tables, (
        f"[{migrated_db.id}] models declare tables the migration never creates: {missing_tables}"
    )

    drift: dict[str, tuple[set[str], set[str]]] = {}
    for table, columns in declared.items():
        got = migrated[table]
        if columns != got:
            drift[table] = (columns - got, got - columns)
    assert not drift, f"[{migrated_db.id}] column drift (models-only, migration-only): {drift}"


def test_migration_creates_every_declared_index(migrated_db: Dialect) -> None:
    """Including `uq_versions_project_ordinal_live`, the partial unique index
    that makes "go back and generate again" possible — a plain unique
    constraint there raises on the truncate-then-regenerate path. Postgres is
    what actually validates this is legal partial-index DDL; SQLite accepts
    far more than Postgres does here."""
    engine = create_engine(migrated_db.sync_url)
    try:
        inspector = inspect(engine)
        created = {
            table: {
                index["name"]
                for index in inspector.get_indexes(table)
                if index["name"] and not index["name"].startswith("sqlite_autoindex")
            }
            for table in inspector.get_table_names()
        }
    finally:
        engine.dispose()

    for table in Base.metadata.sorted_tables:
        declared = {index.name for index in table.indexes}
        assert declared <= created.get(table.name, set()), (
            f"[{migrated_db.id}] {table.name}: declared but not created by the migration: "
            f"{declared - created.get(table.name, set())}"
        )


def test_migration_creates_no_index_the_models_do_not_declare(migrated_db: Dialect) -> None:
    """The other direction, which is how a removed index lingers: dropping
    `index=True` from a column without touching the migration leaves an index
    nothing declares and every write pays for."""
    engine = create_engine(migrated_db.sync_url)
    try:
        inspector = inspect(engine)
        created = {
            table: {
                index["name"]
                for index in inspector.get_indexes(table)
                if index["name"] and not index["name"].startswith("sqlite_autoindex")
            }
            for table in inspector.get_table_names()
        }
    finally:
        engine.dispose()

    declared_by_table = {
        table.name: {index.name for index in table.indexes}
        # Unique constraints surface as indexes in SQLite's inspector, so they
        # are counted as declared too — they are, just via a different construct.
        | {c.name for c in table.constraints if c.name and c.name.startswith("uq_")}
        for table in Base.metadata.sorted_tables
    }

    for table, names in created.items():
        extra = names - declared_by_table.get(table, set())
        assert not extra, (
            f"[{migrated_db.id}] {table}: migration creates undeclared indexes {extra}"
        )


def test_downgrade_then_upgrade_leaves_the_same_schema(dialect: Dialect) -> None:
    """A migration that cannot be rolled back is a deploy that cannot be
    rolled back. This is the half `§12`'s "up/down/up against Postgres" row
    exists for — an `upgrade head` that only ever runs forward on an empty
    database passes even when a rollback would strand a table."""
    assert _alembic(["upgrade", "head"], dialect.async_url).returncode == 0
    engine = create_engine(dialect.sync_url)
    try:
        before = sorted(inspect(engine).get_table_names())
    finally:
        engine.dispose()

    assert _alembic(["downgrade", "base"], dialect.async_url).returncode == 0
    engine = create_engine(dialect.sync_url)
    try:
        emptied = [t for t in inspect(engine).get_table_names() if t != "alembic_version"]
    finally:
        engine.dispose()
    assert emptied == [], f"[{dialect.id}] downgrade left tables behind: {emptied}"

    assert _alembic(["upgrade", "head"], dialect.async_url).returncode == 0
    engine = create_engine(dialect.sync_url)
    try:
        after = sorted(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    assert after == before
