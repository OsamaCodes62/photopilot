from __future__ import annotations

import base64
from datetime import UTC, datetime

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import AdAttempt
from app.ids import new_id
from app.services import ads, credits


def signed_query(
    private_key: ec.EllipticCurvePrivateKey, attempt: AdAttempt, transaction: str
) -> str:
    prefix = (
        f"ad_unit=12345&custom_data={attempt.id}&reward_amount=1&"
        f"timestamp={int(datetime.now(UTC).timestamp() * 1000)}&"
        f"transaction_id={transaction}&user_id={attempt.device_id}"
    )
    signature = private_key.sign(prefix.encode(), ec.ECDSA(hashes.SHA256()))
    encoded = base64.urlsafe_b64encode(signature).decode().rstrip("=")
    return f"{prefix}&signature={encoded}&key_id=7"


@pytest.mark.asyncio
async def test_each_verified_ad_grants_once_and_a_duplicate_does_not(
    session: AsyncSession, settings: Settings, device_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    private_key = ec.generate_private_key(ec.SECP256R1())
    pem = (
        private_key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    monkeypatch.setattr(ads, "_keys", {"7": pem})
    monkeypatch.setattr(ads, "_keys_fetched_at", datetime.now(UTC))
    config = settings.model_copy(update={"admob_generate_ad_unit_id": "ca-app-pub-x/12345"})
    first = AdAttempt(id=new_id(), device_id=device_id, purpose="generate")
    second = AdAttempt(id=new_id(), device_id=device_id, purpose="generate")
    session.add_all([first, second])
    await session.commit()

    initial = await credits.balance(session, device_id)
    for attempt, tx in ((first, "tx1"), (second, "tx2")):
        values = await ads.verify_callback(signed_query(private_key, attempt, tx))
        await ads.complete_attempt(session, values, config)
        await session.commit()
    grant = settings.ad_reward_grant_credits
    assert await credits.balance(session, device_id) == initial + 2 * grant
    assert await ads.reward_usage(session, device_id) == (2, 2)

    # Google retries delivery: the same transaction must not pay twice.
    values = await ads.verify_callback(signed_query(private_key, second, "tx2"))
    await ads.complete_attempt(session, values, config)
    await session.commit()
    assert await credits.balance(session, device_id) == initial + 2 * grant


@pytest.mark.asyncio
async def test_daily_reward_cap_stops_granting_once_reached(
    session: AsyncSession, settings: Settings, device_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Accounts spec decision #2: a device at the cap keeps completing ads
    but stops earning credits once it has already earned
    `ad_reward_daily_cap` of them today."""
    private_key = ec.generate_private_key(ec.SECP256R1())
    pem = (
        private_key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    monkeypatch.setattr(ads, "_keys", {"7": pem})
    monkeypatch.setattr(ads, "_keys_fetched_at", datetime.now(UTC))
    config = settings.model_copy(
        update={"admob_generate_ad_unit_id": "ca-app-pub-x/12345", "ad_reward_daily_cap": 2}
    )
    initial = await credits.balance(session, device_id)

    # Four completed "generate" ads would ordinarily earn four grants — the
    # cap of 2 must stop it at two.
    for n in range(4):
        attempt = AdAttempt(id=new_id(), device_id=device_id, purpose="generate")
        session.add(attempt)
        await session.commit()
        values = await ads.verify_callback(signed_query(private_key, attempt, f"tx-{n}"))
        await ads.complete_attempt(session, values, config)
        await session.commit()

    assert (
        await credits.balance(session, device_id) == initial + 2 * settings.ad_reward_grant_credits
    )


@pytest.mark.asyncio
async def test_weekly_cap_counts_earlier_days_this_week(
    session: AsyncSession, device_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Six a week keeps a free user's ad credits under the cheapest plan:
    with five already earned on earlier days this week, today allows one
    more even though the daily cap alone would allow two — and grants from
    last week do not count."""
    monkeypatch.setattr(ads, "_week_start", lambda: "2026-09-28")
    for day, count in (("2026-09-27", 2), ("2026-09-28", 2), ("2026-09-29", 2), ("2026-09-30", 1)):
        monkeypatch.setattr(ads, "_today", lambda day=day: day)
        for _ in range(count):
            assert await ads.reserve_ad_reward(session, device_id, daily_cap=2, weekly_cap=6)
    monkeypatch.setattr(ads, "_today", lambda: "2026-10-01")
    allowed = [
        await ads.reserve_ad_reward(session, device_id, daily_cap=2, weekly_cap=6) for _ in range(3)
    ]
    await session.commit()
    assert allowed == [True, False, False]
    assert await ads.reward_usage(session, device_id) == (1, 6)


@pytest.mark.asyncio
async def test_reserve_daily_ad_reward_is_a_single_atomic_upsert(
    session: AsyncSession, device_id: str
) -> None:
    """The cap has to be enforced by one statement, not a read then a write —
    otherwise two racing SSV callbacks can both read "under the cap" and both
    proceed. Simulated here by calling it more times than the cap allows and
    checking the count of successes matches the cap exactly, which a
    read-then-write implementation would also happen to pass sequentially;
    what actually matters (documented, not re-provable without real
    concurrency in a single-connection SQLite test) is that this is one
    `INSERT ... ON CONFLICT ... DO UPDATE ... WHERE` round trip per call."""
    allowed = [await ads.reserve_daily_ad_reward(session, device_id, cap=3) for _ in range(5)]
    await session.commit()
    assert allowed == [True, True, True, False, False]


@pytest.mark.asyncio
async def test_download_ad_is_consumed_once(
    session: AsyncSession, settings: Settings, device_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    private_key = ec.generate_private_key(ec.SECP256R1())
    pem = (
        private_key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    monkeypatch.setattr(ads, "_keys", {"7": pem})
    monkeypatch.setattr(ads, "_keys_fetched_at", datetime.now(UTC))
    config = settings.model_copy(update={"admob_download_ad_unit_id": "ca-app-pub-x/12345"})
    attempt = AdAttempt(id=new_id(), device_id=device_id, purpose="download")
    session.add(attempt)
    await session.commit()
    assert not await ads.consume_download(session, device_id)
    values = await ads.verify_callback(signed_query(private_key, attempt, "download-tx"))
    await ads.complete_attempt(session, values, config)
    await session.commit()
    assert await ads.consume_download(session, device_id)
    await session.commit()
    assert not await ads.consume_download(session, device_id)


@pytest.mark.asyncio
async def test_tampered_ad_callback_is_rejected(
    device_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    private_key = ec.generate_private_key(ec.SECP256R1())
    pem = (
        private_key.public_key()
        .public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)
        .decode()
    )
    monkeypatch.setattr(ads, "_keys", {"7": pem})
    monkeypatch.setattr(ads, "_keys_fetched_at", datetime.now(UTC))
    attempt = AdAttempt(id=new_id(), device_id=device_id, purpose="generate")
    query = signed_query(private_key, attempt, "tx")
    with pytest.raises(ads.InvalidAdCallback):
        await ads.verify_callback(query.replace("reward_amount=1", "reward_amount=2"))
