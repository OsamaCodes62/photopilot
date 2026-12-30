"""Sign in with Apple / Google, the migration transaction, and the new
invariant that a purchase can never sync while anonymous.

Accounts spec decisions #1, #3, #5, #9. Runs through the real FastAPI app —
attest, sign in, inspect the balance — the same way `test_api_integration.py`
exercises the golden path, because the property under test ("a second device
signing into an existing account never adds its balance") is a statement
about the whole request/response cycle, not about one function in isolation.

Uses its own `_attest_device` rather than `test_api_integration._attest`:
that helper's `key_id` is a fixed literal, which is exactly right for tests
that want the SAME device back on a second call, and exactly wrong here,
where two independent anonymous installations have to be two independent
devices.
"""

from __future__ import annotations

import httpx
import pytest

from app.config import Settings
from app.services import identity


async def _attest_device(client: httpx.AsyncClient, key_id: str) -> dict[str, str]:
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


def _mock_apple(monkeypatch: pytest.MonkeyPatch, subject: str) -> None:
    async def fake(identity_token: str, settings: object) -> str:
        assert identity_token == "fake-apple-identity-token"
        return subject

    monkeypatch.setattr(identity, "verify_apple_identity_token", fake)


async def test_sign_in_migrates_the_devices_balance_and_grants_the_bonus_once(
    client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    _mock_apple(monkeypatch, "apple-subject-1")
    headers = await _attest_device(client, "device-1")

    before_sign_in = (await client.get("/v1/me", headers=headers)).json()
    anonymous_balance = before_sign_in["credits"]
    assert anonymous_balance > 0
    assert before_sign_in["user_id"] is None

    response = await client.post(
        "/v1/auth/apple", json={"identity_token": "fake-apple-identity-token"}, headers=headers
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["bonus_granted"] is True
    assert body["migrated_credits"] == anonymous_balance
    # decision #4/#5's signup bonus
    assert body["credits"] == anonymous_balance + settings.signin_bonus_credits
    user_headers = {"Authorization": f"Bearer {body['token']}"}

    # The device's own balance is zeroed — decision #5(d): no double
    # availability of the same credits under the old anonymous identity.
    still_anonymous = await client.get("/v1/me", headers=headers)
    assert still_anonymous.json()["credits"] == 0

    # `GET /v1/me` lands this brand-new user's very first recurring free-tier
    # grant (this fixture's `free_credits_per_month`, unlike production's
    # default of 0). Under ADR-003 A5 a recurring grant does NOT add to what
    # is already there — it wipes the balance and replaces it. So the
    # migrated credits and the sign-in bonus asserted above are both gone the
    # moment that grant lands, and the balance is exactly one period's
    # allowance.
    #
    # That is the deliberate consequence of "credits do not roll over,
    # whatever their source". It is only reachable here because the fixture
    # gives the free tier a recurring grant; production's free tier has none
    # (`free_credits_per_month = 0`), so a free signed-in user keeps their
    # migrated balance and bonus until they subscribe.
    signed_in = await client.get("/v1/me", headers=user_headers)
    assert signed_in.json()["user_id"] == body["user_id"]
    expected = settings.free_credits_per_month
    assert signed_in.json()["credits"] == expected

    # Signing in again (a token refresh, or the same device re-authenticating)
    # resolves to the SAME user and grants neither the bonus nor a second
    # migration — decision #5's "first sign-in only" gate.
    again = await client.post(
        "/v1/auth/apple", json={"identity_token": "fake-apple-identity-token"}, headers=headers
    )
    assert again.status_code == 200, again.text
    assert again.json()["user_id"] == body["user_id"]
    assert again.json()["bonus_granted"] is False
    assert again.json()["migrated_credits"] == 0
    assert again.json()["credits"] == expected


async def test_a_second_anonymous_device_signing_into_an_existing_account_adds_nothing(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The explicit guard in decision #5: a returning identity's balance is
    never the SUM of every device that has ever signed into it."""
    _mock_apple(monkeypatch, "apple-subject-shared")
    device_a = await _attest_device(client, "device-a")
    first = await client.post(
        "/v1/auth/apple", json={"identity_token": "fake-apple-identity-token"}, headers=device_a
    )
    assert first.status_code == 200, first.text
    established_balance = first.json()["credits"]

    # A second, independent anonymous installation — its own attestation, its
    # own free credits — signs into the SAME Apple identity.
    device_b = await _attest_device(client, "device-b")
    own_free_credits = (await client.get("/v1/me", headers=device_b)).json()["credits"]
    assert own_free_credits > 0

    second = await client.post(
        "/v1/auth/apple", json={"identity_token": "fake-apple-identity-token"}, headers=device_b
    )
    assert second.status_code == 200, second.text
    assert second.json()["user_id"] == first.json()["user_id"]
    assert second.json()["migrated_credits"] == 0
    assert second.json()["bonus_granted"] is False
    # Not `established_balance + own_free_credits` — device B's local balance
    # is never summed into an account that already exists.
    assert second.json()["credits"] == established_balance

    # Device B's own free credits are still sitting on device B, unreachable
    # by the account it just signed into — spendable only if it ever signs
    # out and generates anonymously again.
    assert (await client.get("/v1/me", headers=device_b)).json()["credits"] == own_free_credits


async def test_purchases_sync_is_unreachable_while_anonymous(client: httpx.AsyncClient) -> None:
    """Decision #9: enforced server-side, not merely by client UX — a
    modified/bypassed client presenting a device token here cannot resolve
    to a real account."""
    headers = await _attest_device(client, "device-anon")
    response = await client.post("/v1/purchases/sync", headers=headers)
    assert response.status_code == 401
    assert response.json()["error"]["category"] == "unauthorized"


async def test_sign_in_links_the_device_and_the_account_takes_its_alias(
    client: httpx.AsyncClient, app, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Attesting names a device; the first sign-in records the device on the
    account (even with nothing to migrate) and hands the device's alias to
    the new account, so operators keep one name for one person."""
    from app.db.models import AccountDevice, OwnerAlias
    from app.services import aliases

    _mock_apple(monkeypatch, "apple-subject-alias")
    device = await _attest_device(client, "alias-device")
    device_id = (await client.get("/v1/me", headers=device)).json()["device_id"]
    async with app.state.services.session_factory() as session:
        device_alias = await aliases.get(session, "device", device_id)
        assert device_alias is not None
        original = device_alias.alias

    signed_in = await client.post(
        "/v1/auth/apple", json={"identity_token": "fake-apple-identity-token"}, headers=device
    )
    assert signed_in.status_code == 200, signed_in.text
    user_id = signed_in.json()["user_id"]

    async with app.state.services.session_factory() as session:
        assert await session.get(AccountDevice, (user_id, device_id)) is not None
        account_alias = await session.get(OwnerAlias, ("user", user_id))
        new_device_alias = await session.get(OwnerAlias, ("device", device_id))
        assert account_alias is not None and account_alias.alias == original
        assert new_device_alias is not None and new_device_alias.alias != original
