"""The account's name and profile photo (Design/design_handoff_profile).

Through the real app, like `test_accounts.py`: attest, sign in with a faked
Supabase session, then read and write the profile the way the Profile and
Account screens do.
"""

from __future__ import annotations

import io

import httpx
import pytest
from fastapi import FastAPI
from PIL import Image
from sqlalchemy import select

from app.db.models import User
from app.services import identity, profile
from tests.test_api_integration import _upload_committed_asset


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


def _fake_supabase(
    monkeypatch: pytest.MonkeyPatch, *, subject: str = "sb-1", name: str | None = None
) -> None:
    async def verify(access_token: str, settings: object) -> tuple[str, str | None, str | None]:
        return subject, "maya.r@gmail.com", name

    monkeypatch.setattr(identity, "verify_supabase_access_token", verify)


async def _sign_in(
    client: httpx.AsyncClient, device: dict[str, str], *, display_name: str | None = None
) -> dict[str, str]:
    body: dict[str, str] = {"access_token": "sb-token"}
    if display_name is not None:
        body["display_name"] = display_name
    response = await client.post("/v1/auth/supabase", json=body, headers=device)
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


async def test_an_anonymous_device_has_no_profile_and_cannot_write_one(
    client: httpx.AsyncClient,
) -> None:
    device = await _attest(client, "anon")
    me = (await client.get("/v1/me", headers=device)).json()
    assert me["profile"] is None
    response = await client.patch("/v1/me/profile", json={"name": "Maya"}, headers=device)
    assert response.status_code == 401


async def test_the_sign_up_name_seeds_the_profile_and_a_later_rename_sticks(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_supabase(monkeypatch, name="  Maya   Rao ")
    user = await _sign_in(client, await _attest(client, "phone"))

    me = (await client.get("/v1/me", headers=user)).json()
    assert me["profile"] == {
        "name": "Maya Rao",
        "email": "maya.r@gmail.com",
        "avatar_url": None,
        "avatar_id": None,
    }

    renamed = await client.patch("/v1/me/profile", json={"name": "M. Rao"}, headers=user)
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "M. Rao"

    # Signing in again (a second phone) must not put the metadata name back.
    again = await _sign_in(client, await _attest(client, "tablet"))
    assert (await client.get("/v1/me", headers=again)).json()["profile"]["name"] == "M. Rao"

    cleared = await client.patch("/v1/me/profile", json={"name": "   "}, headers=user)
    assert cleared.json()["name"] is None


async def test_the_client_name_hint_covers_a_provider_without_one(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_supabase(monkeypatch, name=None)
    user = await _sign_in(client, await _attest(client, "phone"), display_name="Maya Rao")
    assert (await client.get("/v1/me", headers=user)).json()["profile"]["name"] == "Maya Rao"


async def test_setting_replacing_and_removing_the_photo(
    app: FastAPI, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_supabase(monkeypatch, name="Maya Rao")
    user = await _sign_in(client, await _attest(client, "phone"))
    store = app.state.services.store

    first = await client.put(
        "/v1/me/avatar",
        json={"asset_id": await _upload_committed_asset(client, user, width=1200, height=900)},
        headers=user,
    )
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert first_body["avatar_id"] and first_body["avatar_url"]

    async with app.state.services.session_factory() as s:
        first_key = await s.scalar(select(User.avatar_key))
    assert first_key is not None and first_key.startswith("acct/")
    stored = await store.get_bytes(first_key)
    with Image.open(io.BytesIO(stored)) as image:
        # Squared from the 4:3 upload, and shrunk to the stored edge.
        assert image.size == (profile.AVATAR_EDGE, profile.AVATAR_EDGE)

    me = (await client.get("/v1/me", headers=user)).json()
    assert me["profile"]["avatar_id"] == first_body["avatar_id"]

    second = await client.put(
        "/v1/me/avatar",
        json={"asset_id": await _upload_committed_asset(client, user)},
        headers=user,
    )
    assert second.json()["avatar_id"] != first_body["avatar_id"]
    # The replaced photo does not linger.
    assert await store.head(first_key) is None

    removed = await client.delete("/v1/me/avatar", headers=user)
    assert removed.status_code == 200
    assert removed.json()["avatar_id"] is None
    assert (await client.get("/v1/me", headers=user)).json()["profile"]["avatar_url"] is None


async def test_another_devices_upload_cannot_become_the_photo(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_supabase(monkeypatch)
    user = await _sign_in(client, await _attest(client, "phone"))
    stranger = await _attest(client, "stranger")
    theirs = await _upload_committed_asset(client, stranger)

    response = await client.put("/v1/me/avatar", json={"asset_id": theirs}, headers=user)
    assert response.status_code == 404


async def test_deleting_the_account_deletes_the_photo(
    app: FastAPI, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fake_supabase(monkeypatch)

    async def delete_supabase_user(subject: str, settings: object) -> None:
        return None

    monkeypatch.setattr(identity, "delete_supabase_user", delete_supabase_user)
    user = await _sign_in(client, await _attest(client, "phone"))
    await client.put(
        "/v1/me/avatar",
        json={"asset_id": await _upload_committed_asset(client, user)},
        headers=user,
    )
    async with app.state.services.session_factory() as s:
        key = await s.scalar(select(User.avatar_key))
    assert key is not None

    assert (await client.delete("/v1/me", headers=user)).status_code == 204
    assert await app.state.services.store.head(key) is None


def test_names_are_collapsed_and_capped() -> None:
    assert profile.clean_name(None) is None
    assert profile.clean_name(" \n ") is None
    assert profile.clean_name("Maya\tRao") == "Maya Rao"
    assert len(profile.clean_name("x" * 200) or "") == profile.NAME_MAX
