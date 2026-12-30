"""Migration 0010 scales existing balances without rewriting history.

The redenomination (one standard edit went from 1 credit to 10) leaves every
already-written ledger row denominated in the old unit. 0010's job is to make
those balances worth the same against the new prices — and to do it by
appending, because `credit_ledger` is append-only and `services/credits.balance`
is a `SUM(delta)` projection over it.

These run against SQLite only: what is under test here is arithmetic and row
counts, not the DDL portability that `test_migrations.py` covers on both
dialects.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from tests.test_migrations import _alembic

REDENOMINATION_FACTOR = 10


@pytest.fixture
def db(tmp_path: Path) -> tuple[str, str]:
    """A database stopped at 0009 — the revision immediately before 0010 —
    so a test can write old-denomination rows before the scaling runs."""
    path = tmp_path / "redenom.db"
    async_url = f"sqlite+aiosqlite:///{path}"
    sync_url = f"sqlite:///{path}"
    result = _alembic(["upgrade", "0009"], async_url)
    assert result.returncode == 0, f"upgrade 0009 failed:\n{result.stdout}\n{result.stderr}"
    return async_url, sync_url


def _device(connection, device_id: str) -> None:
    connection.execute(
        text(
            "INSERT INTO devices "
            "(id, platform, attestation_key_id, created_at, last_seen_at, subscribed) "
            "VALUES (:id, 'ios', :key, :now, :now, 0)"
        ),
        {"id": device_id, "key": f"key-{device_id}", "now": datetime.now(UTC)},
    )


def _ledger_row(connection, *, device_id: str, delta: int, balance_after: int) -> None:
    connection.execute(
        text(
            "INSERT INTO credit_ledger (id, device_id, delta, reason, balance_after, created_at) "
            "VALUES (:id, :device_id, :delta, 'manual_adjustment', :balance_after, :now)"
        ),
        {
            "id": str(uuid.uuid4()),
            "device_id": device_id,
            "delta": delta,
            "balance_after": balance_after,
            "now": datetime.now(UTC),
        },
    )


def _balance(connection, device_id: str) -> int:
    return int(
        connection.execute(
            text("SELECT COALESCE(SUM(delta), 0) FROM credit_ledger WHERE device_id = :id"),
            {"id": device_id},
        ).scalar_one()
    )


def _row_count(connection, device_id: str) -> int:
    return int(
        connection.execute(
            text("SELECT COUNT(*) FROM credit_ledger WHERE device_id = :id"),
            {"id": device_id},
        ).scalar_one()
    )


def test_upgrade_scales_positive_balances_by_ten_and_leaves_history_intact(
    db: tuple[str, str],
) -> None:
    async_url, sync_url = db
    spender, saver = str(uuid.uuid4()), str(uuid.uuid4())

    engine = create_engine(sync_url)
    with engine.begin() as connection:
        _device(connection, spender)
        _device(connection, saver)
        # A grant then a debit: balance 3, written across two rows.
        _ledger_row(connection, device_id=spender, delta=8, balance_after=8)
        _ledger_row(connection, device_id=spender, delta=-5, balance_after=3)
        _ledger_row(connection, device_id=saver, delta=20, balance_after=20)

    result = _alembic(["upgrade", "head"], async_url)
    assert result.returncode == 0, f"upgrade head failed:\n{result.stdout}\n{result.stderr}"

    with engine.begin() as connection:
        assert _balance(connection, spender) == 3 * REDENOMINATION_FACTOR
        assert _balance(connection, saver) == 20 * REDENOMINATION_FACTOR
        # Appended, not rewritten: each owner gained exactly one row, and the
        # originals still read the way they were written.
        assert _row_count(connection, spender) == 3
        assert _row_count(connection, saver) == 2
        original = connection.execute(
            text(
                "SELECT delta, balance_after FROM credit_ledger "
                "WHERE device_id = :id ORDER BY created_at, balance_after LIMIT 1"
            ),
            {"id": saver},
        ).one()
        assert tuple(original) == (20, 20)
    engine.dispose()


def test_upgrade_is_a_no_op_when_no_owner_holds_a_positive_balance(
    db: tuple[str, str],
) -> None:
    """The property that makes 0010 safe to ship without first knowing whether
    production has live users: nothing to scale means nothing written."""
    async_url, sync_url = db
    spent_out, never_used = str(uuid.uuid4()), str(uuid.uuid4())

    engine = create_engine(sync_url)
    with engine.begin() as connection:
        _device(connection, spent_out)
        _device(connection, never_used)
        _ledger_row(connection, device_id=spent_out, delta=4, balance_after=4)
        _ledger_row(connection, device_id=spent_out, delta=-4, balance_after=0)

    result = _alembic(["upgrade", "head"], async_url)
    assert result.returncode == 0, f"upgrade head failed:\n{result.stdout}\n{result.stderr}"

    with engine.begin() as connection:
        assert _balance(connection, spent_out) == 0
        assert _row_count(connection, spent_out) == 2  # untouched
        assert _row_count(connection, never_used) == 0
    engine.dispose()


def test_downgrade_restores_the_original_denomination(db: tuple[str, str]) -> None:
    async_url, sync_url = db
    device_id = str(uuid.uuid4())

    engine = create_engine(sync_url)
    with engine.begin() as connection:
        _device(connection, device_id)
        _ledger_row(connection, device_id=device_id, delta=7, balance_after=7)

    assert _alembic(["upgrade", "head"], async_url).returncode == 0
    with engine.begin() as connection:
        assert _balance(connection, device_id) == 70

    result = _alembic(["downgrade", "0009"], async_url)
    assert result.returncode == 0, f"downgrade failed:\n{result.stdout}\n{result.stderr}"
    with engine.begin() as connection:
        assert _balance(connection, device_id) == 7
    engine.dispose()
