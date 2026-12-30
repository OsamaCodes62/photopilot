"""`DELETE /v1/me` for a signed-in account, and the rows a device deletion used
to trip over.

Two things `test_account_deletion.py` does not reach:

* A device that had watched a rewarded ad, bought credits or reported a result
  could not be deleted at all: those rows reference the device (or one of its
  versions) and the final `DELETE FROM devices` failed on the foreign key.
* A signed-in caller's deletion used to erase only the calling device. The
  account row, its ledger, its other devices and its Supabase login all
  survived — so "delete my account" deleted nothing a person would call their
  account, and signing in again brought the whole balance back.
"""

from __future__ import annotations

from collections.abc import Callable

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import (
    AccountDevice,
    AdAttempt,
    AdRewardDailyCap,
    CreditLedger,
    Device,
    GeneratedContentReport,
    Project,
    PurchaseGrant,
    User,
    Version,
)
from app.errors import ApiError, ErrorCategory
from app.ids import new_id
from app.services import account, identity
from app.storage.local import LocalObjectStore

# ------------------------------------------------ rows that blocked deletion


async def test_a_device_with_ads_purchases_and_reports_can_be_deleted(
    session: AsyncSession,
    store: LocalObjectStore,
    device_id: str,
    project_with_original: tuple[Project, Version],
) -> None:
    _, original = project_with_original
    session.add_all(
        [
            AdAttempt(id=new_id(), device_id=device_id, purpose="generate"),
            AdRewardDailyCap(id=new_id(), device_id=device_id, day="2026-09-25", count=1),
            PurchaseGrant(id="txn-1", device_id=device_id, product_id="credits_50", credits=50),
            GeneratedContentReport(
                id=new_id(), device_id=device_id, version_id=original.id, category="other"
            ),
        ]
    )
    await session.commit()

    await account.delete_account(session, store, device_id)
    await session.commit()

    assert await session.get(Device, device_id) is None
    for model in (AdAttempt, AdRewardDailyCap, GeneratedContentReport):
        assert (await session.scalar(select(func.count()).select_from(model))) == 0
    # A purchase is a financial record and its id is what stops a replayed
    # receipt crediting twice, so it stays — with no owner.
    grant = await session.get(PurchaseGrant, "txn-1")
    assert grant is not None
    assert grant.device_id is None and grant.user_id is None


# -------------------------------------------------------- signed-in deletion


async def _attest(client: httpx.AsyncClient, key_id: str) -> dict[str, str]:
    challenge = (await client.get("/v1/auth/challenge")).json()
    response = await client.post(
        "/v1/auth/attest",
        json={
            "platform": "ios",
            "attestation": "fake-attestation",
            "key_id": key_id,
            "challenge_id": challenge["challenge_id"],
        },
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


async def _sign_in(client: httpx.AsyncClient, device_headers: dict[str, str]) -> dict[str, str]:
    response = await client.post(
        "/v1/auth/supabase", json={"access_token": "sb-token"}, headers=device_headers
    )
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


@pytest.fixture
def supabase_calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Every Supabase user the deletion asked to delete."""

    async def verify(access_token: str, settings: object) -> tuple[str, str | None, str | None]:
        return "supabase-user-1", "person@example.com", "Maya Rao"

    calls: list[str] = []

    async def delete(subject: str, settings: object) -> None:
        calls.append(subject)

    monkeypatch.setattr(identity, "verify_supabase_access_token", verify)
    monkeypatch.setattr(identity, "delete_supabase_user", delete)
    return calls


async def test_deleting_a_signed_in_account_erases_the_account_everywhere(
    app: FastAPI,
    client: httpx.AsyncClient,
    supabase_calls: list[str],
) -> None:
    from tests.test_api_integration import _create_project, _upload_committed_asset

    phone = await _sign_in(client, await _attest(client, "phone"))
    tablet = await _sign_in(client, await _attest(client, "tablet"))
    for headers in (phone, tablet):
        await _create_project(client, headers, await _upload_committed_asset(client, headers))

    async with app.state.services.session_factory() as s:
        user_id = await s.scalar(select(User.id))
        assert (await s.scalar(select(func.count()).select_from(Device))) == 2

    response = await client.delete("/v1/me", headers=phone)
    assert response.status_code == 204, response.text

    assert supabase_calls == ["supabase-user-1"]
    async with app.state.services.session_factory() as s:
        assert await s.get(User, user_id) is None
        for model in (Device, Project, AccountDevice):
            assert (await s.scalar(select(func.count()).select_from(model))) == 0
        # Ledger rows survive for retention, owned by nobody.
        owned = await s.scalar(
            select(func.count())
            .select_from(CreditLedger)
            .where((CreditLedger.user_id.is_not(None)) | (CreditLedger.device_id.is_not(None)))
        )
        assert owned == 0
        assert (await s.scalar(select(func.count()).select_from(CreditLedger))) > 0

    # The other device's token names a device that no longer exists.
    assert (await client.get("/v1/me", headers=tablet)).status_code == 401


async def test_signing_in_again_after_deletion_starts_a_new_account(
    client: httpx.AsyncClient, settings: Settings, supabase_calls: list[str]
) -> None:
    first = await client.post(
        "/v1/auth/supabase",
        json={"access_token": "sb-token"},
        headers=await _attest(client, "phone"),
    )
    user_headers = {"Authorization": f"Bearer {first.json()['token']}"}
    assert (await client.delete("/v1/me", headers=user_headers)).status_code == 204

    again = await client.post(
        "/v1/auth/supabase",
        json={"access_token": "sb-token"},
        headers=await _attest(client, "phone"),
    )
    assert again.status_code == 200, again.text
    assert again.json()["user_id"] != first.json()["user_id"]


async def test_a_supabase_failure_leaves_the_account_rows_for_a_retry(
    app: FastAPI,
    client: httpx.AsyncClient,
    supabase_calls: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = await _sign_in(client, await _attest(client, "phone"))

    async def unavailable(subject: str, settings: object) -> None:
        raise ApiError(ErrorCategory.PROVIDER_UNAVAILABLE, detail="Supabase Auth is unavailable")

    monkeypatch.setattr(identity, "delete_supabase_user", unavailable)
    assert (await client.delete("/v1/me", headers=headers)).status_code >= 500

    async with app.state.services.session_factory() as s:
        assert (await s.scalar(select(func.count()).select_from(User))) == 1
        assert (await s.scalar(select(func.count()).select_from(Device))) == 1


# ----------------------------------------------------- the Supabase admin call


def _patch_transport(
    monkeypatch: pytest.MonkeyPatch, handler: Callable[[httpx.Request], httpx.Response]
) -> list[httpx.Request]:
    seen: list[httpx.Request] = []
    real = httpx.AsyncClient

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        lambda **kwargs: real(transport=httpx.MockTransport(recording), **kwargs),
    )
    return seen


def _configured(settings: Settings, env: str = "testing") -> Settings:
    return settings.model_copy(
        update={
            "env": env,
            "supabase_url": "https://project.supabase.co",
            "supabase_secret_key": SecretStr("sb_secret_test"),
        }
    )


async def test_supabase_user_delete_calls_the_admin_endpoint(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = _patch_transport(monkeypatch, lambda request: httpx.Response(200, json={}))
    await identity.delete_supabase_user("user-abc", _configured(settings))

    assert len(seen) == 1
    assert seen[0].method == "DELETE"
    assert str(seen[0].url) == "https://project.supabase.co/auth/v1/admin/users/user-abc"
    assert seen[0].headers["apikey"] == "sb_secret_test"


@pytest.mark.parametrize(("status", "ok"), [(204, True), (404, True), (500, False), (403, False)])
async def test_supabase_user_delete_treats_already_gone_as_done(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, status: int, ok: bool
) -> None:
    _patch_transport(monkeypatch, lambda request: httpx.Response(status))
    configured = _configured(settings)

    if ok:
        await identity.delete_supabase_user("user-abc", configured)
    else:
        with pytest.raises(ApiError):
            await identity.delete_supabase_user("user-abc", configured)


async def test_supabase_user_delete_refuses_to_skip_outside_local(settings: Settings) -> None:
    hosted = settings.model_copy(update={"env": "testing", "supabase_secret_key": None})
    with pytest.raises(ApiError):
        await identity.delete_supabase_user("user-abc", hosted)

    local = settings.model_copy(update={"env": "local", "supabase_secret_key": None})
    await identity.delete_supabase_user("user-abc", local)
