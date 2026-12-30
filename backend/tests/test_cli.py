"""The maintenance CLI.

`app/cli.py` is how the retention sweep actually gets run — a scheduled command
rather than a thread inside the API process, because a thread would run N times
on N instances and stop running whenever the last one was restarting. That makes
its exit code load-bearing: it is the only thing a scheduler sees.
"""

from __future__ import annotations

import pytest

from app import cli


def test_gc_exits_zero_when_nothing_failed(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setenv("PHOTOPILOT_ENV", "ci")
    monkeypatch.setenv("PHOTOPILOT_PROVIDER", "mock")
    monkeypatch.setenv("PHOTOPILOT_DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path / 'gc.db'}")
    monkeypatch.setenv("PHOTOPILOT_LOCAL_STORAGE_DIR", str(tmp_path / "objects"))

    from app.config import get_settings
    from app.db.base import Base, create_engine

    get_settings.cache_clear()

    # The sweep runs against a real (empty) schema rather than a mocked
    # session, so an "it found nothing" pass still exercises every query.
    import asyncio

    async def _create_schema() -> None:
        engine = create_engine(get_settings().database_url)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()

    asyncio.run(_create_schema())

    assert cli.main(["gc"]) == 0
    get_settings.cache_clear()


def test_gc_exits_non_zero_when_objects_could_not_be_deleted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A bucket that has started refusing deletes must not look like a
    successful nightly run while the backlog grows behind it."""
    from app.services.gc import SweepResult

    async def failing_run_all(*_args, **_kwargs) -> SweepResult:  # type: ignore[no-untyped-def]
        return SweepResult(uploads_purged=2, objects_deleted=1, objects_failed=1)

    monkeypatch.setattr("app.services.gc.run_all", failing_run_all)
    monkeypatch.setenv("PHOTOPILOT_ENV", "ci")
    monkeypatch.setenv("PHOTOPILOT_PROVIDER", "mock")
    monkeypatch.setenv("PHOTOPILOT_DATABASE_URL", "sqlite+aiosqlite:///:memory:")

    from app.config import get_settings

    get_settings.cache_clear()
    assert cli.main(["gc"]) == 1
    get_settings.cache_clear()


def test_gc_against_an_unmigrated_database_says_so_instead_of_raising(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:  # type: ignore[no-untyped-def]
    """The likeliest operator error: a sweep pointed at a database the release
    step never migrated. It must exit non-zero with a legible reason, not a
    SQLAlchemy traceback whose meaning is one missing command."""
    monkeypatch.setenv("PHOTOPILOT_ENV", "ci")
    monkeypatch.setenv("PHOTOPILOT_PROVIDER", "mock")
    monkeypatch.setenv(
        "PHOTOPILOT_DATABASE_URL", f"sqlite+aiosqlite:///{tmp_path / 'never-migrated.db'}"
    )
    monkeypatch.setenv("PHOTOPILOT_LOCAL_STORAGE_DIR", str(tmp_path / "objects"))

    from app.config import get_settings

    get_settings.cache_clear()
    assert cli.main(["gc"]) == 2
    get_settings.cache_clear()


def test_an_unknown_command_is_a_usage_error() -> None:
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["polish-the-brass"])
    assert excinfo.value.code == 2


def test_no_command_is_a_usage_error() -> None:
    with pytest.raises(SystemExit) as excinfo:
        cli.main([])
    assert excinfo.value.code == 2
