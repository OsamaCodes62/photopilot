"""Shared fixtures.

The schema is created straight from `Base.metadata` against an in-memory
SQLite database, not by running the Alembic migration — the migration itself
is exercised separately (`alembic upgrade head` / `downgrade base` / `upgrade
head` again, against both SQLite and, in CI, a real Postgres service
container per plan/06 §12). These fixtures are about the ORM layer and the
services built on it, so paying for a migration run on every test would test
the wrong thing slower.
"""

from __future__ import annotations

import io
from collections.abc import AsyncIterator

import httpx
import pytest
import pytest_asyncio
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import Settings, get_settings
from app.db.base import Base, create_engine, create_session_factory
from app.db.models import Device, Project, User, Version, VersionKind
from app.ids import new_id
from app.main import create_app
from app.services.projects import append_version
from app.storage.local import LocalObjectStore

#: What one standard edit costs, mirrored from `Settings`' shipped default so
#: a test can say "one edit's worth" instead of hardcoding the denomination.
STANDARD_EDIT_COST = Settings.model_fields["edit_credit_cost_standard"].default
#: The CI fixture's starting balance: eight standard edits' worth.
CI_FREE_CREDITS = 8 * STANDARD_EDIT_COST


@pytest.fixture
def settings(tmp_path) -> Settings:
    """A `Settings` instance nothing in the environment can perturb.

    Every field a test might care about is passed explicitly rather than left
    to `.env` or the shell — a stray `PHOTOPILOT_MOCK_FAILURE_RATE` in a
    developer's environment must not make one test flaky for reasons nobody
    can see from the test file.
    """
    return Settings(
        env="ci",
        provider="mock",
        database_url="sqlite+aiosqlite:///:memory:",
        local_storage_dir=str(tmp_path / "objects"),
        jwt_signing_key=None,
        mock_speed=0.001,
        mock_failure_rate=0.0,
        mock_failure_kind=None,
        gemini_timeout_s=30.0,
        job_grace_s=1.0,
        free_credits_per_month=CI_FREE_CREDITS,
        free_signup_credits=CI_FREE_CREDITS,
        daily_spend_ceiling_usd=25.0,
        safety_block_daily_limit=5,
        # Generous on purpose: most tests fire several requests back-to-back
        # in well under a second, which the real 6/min-per-device default
        # (§7.1 row 3) would legitimately 429. The limiter's own behaviour is
        # exercised by test_api_integration's dedicated rate-limit test,
        # which builds its own tightly-configured app rather than relying on
        # this shared fixture.
        device_rpm=1000,
        device_rph=10000,
        ip_rpm=1000,
        ip_rph=10000,
    )


@pytest_asyncio.fixture
async def engine(settings: Settings):
    eng = create_engine(settings.database_url)
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield eng
    await eng.dispose()


@pytest.fixture
def session_factory(engine) -> async_sessionmaker[AsyncSession]:
    return create_session_factory(engine)


@pytest_asyncio.fixture
async def session(session_factory: async_sessionmaker[AsyncSession]) -> AsyncIterator[AsyncSession]:
    async with session_factory() as s:
        yield s


@pytest.fixture
def store(settings: Settings) -> LocalObjectStore:
    return LocalObjectStore(base_dir=settings.local_storage_dir, settings=settings)


@pytest_asyncio.fixture
async def device_id(session: AsyncSession) -> str:
    """One attested device, already committed."""
    device = Device(id=new_id(), platform="ios", attestation_key_id=new_id())
    session.add(device)
    await session.commit()
    return device.id


@pytest_asyncio.fixture
async def user_id(session: AsyncSession) -> str:
    """One signed-in account, already committed — the `User` counterpart of
    `device_id`, for tests exercising owner-generic credit/purchase paths."""
    user = User(id=new_id(), provider="apple", provider_subject=new_id())
    session.add(user)
    await session.commit()
    return user.id


def make_jpeg(width: int, height: int, color: tuple[int, int, int] = (30, 60, 90)) -> bytes:
    """A real, decodable JPEG at exactly `width`x`height` — never a fixture of
    raw bytes standing in for an image, because `probe_dimensions` and
    `normalise_to_source_aspect` need something Pillow can actually open."""
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, format="JPEG", quality=90)
    return buffer.getvalue()


@pytest_asyncio.fixture
async def app(settings: Settings):
    """A real `FastAPI` app, schema created but the lifespan's startup reaper
    and shutdown teardown deliberately skipped — `ASGITransport` does not run
    the lifespan protocol by default, and there is nothing to reap against an
    empty database. The fixture disposes the engine itself instead."""
    get_settings.cache_clear()
    application = create_app(settings)
    async with application.state.services.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    try:
        yield application
    finally:
        await application.state.services.engine.dispose()


@pytest_asyncio.fixture
async def client(app) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


@pytest_asyncio.fixture
async def project_with_original(
    session: AsyncSession, store: LocalObjectStore, device_id: str
) -> tuple[Project, Version]:
    """A project with exactly one version: the untouched original, 800x600."""
    width, height = 800, 600
    project = Project(id=new_id(), device_id=device_id, source_width=width, source_height=height)
    session.add(project)
    await session.flush()
    original: Version = await append_version(
        session,
        store,
        project=project,
        parent=None,
        kind=VersionKind.ORIGINAL,
        label="Original photo",
        image=make_jpeg(width, height),
        width=width,
        height=height,
    )
    await session.commit()
    return project, original
