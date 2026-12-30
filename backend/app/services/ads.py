"""AdMob SSV validation and transactional rewards."""

from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from urllib.parse import parse_qs

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import CursorResult, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import AdAttempt, CreditLedger, Device, LedgerReason
from app.ids import new_id
from app.services import credits
from app.services.credits import CreditOwner

KEYS_URL = "https://www.gstatic.com/admob/reward/verifier-keys.json"
_keys: dict[str, str] = {}
_keys_fetched_at: datetime | None = None


class InvalidAdCallback(ValueError):
    pass


def _today() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%d")


def _week_start() -> str:
    """The Monday (UTC) of the current week, in the same `YYYY-MM-DD` form as
    `AdRewardDailyCap.day` — which sorts as text, so `day >= week_start`
    selects this week's rows."""
    now = datetime.now(UTC)
    return (now - timedelta(days=now.weekday())).strftime("%Y-%m-%d")


async def _earlier_grants_this_week(session: AsyncSession, device_id: str) -> int:
    """Grants on this week's days before today. Only today's row is ever
    written, so this sum cannot move under a racing callback."""
    return int(
        (
            await session.execute(
                text(
                    """
                    SELECT COALESCE(SUM(count), 0) FROM ad_reward_daily_caps
                    WHERE device_id = :device_id AND day >= :week_start AND day < :today
                    """
                ),
                {"device_id": device_id, "week_start": _week_start(), "today": _today()},
            )
        ).scalar_one()
    )


async def reserve_ad_reward(
    session: AsyncSession, device_id: str, daily_cap: int, weekly_cap: int
) -> bool:
    """Whether this grant fits under both the daily and the weekly cap,
    counting it if so. The weekly cap is folded into today's: today may hold
    at most `weekly_cap` minus what earlier days this week already used, and
    the atomic check-and-increment below enforces that on today's row."""
    remaining_this_week = weekly_cap - await _earlier_grants_this_week(session, device_id)
    return await reserve_daily_ad_reward(session, device_id, min(daily_cap, remaining_this_week))


async def reward_usage(session: AsyncSession, device_id: str) -> tuple[int, int]:
    """(grants today, grants this week) for a device."""
    today = int(
        (
            await session.execute(
                text(
                    "SELECT COALESCE(SUM(count), 0) FROM ad_reward_daily_caps "
                    "WHERE device_id = :device_id AND day = :today"
                ),
                {"device_id": device_id, "today": _today()},
            )
        ).scalar_one()
    )
    return today, today + await _earlier_grants_this_week(session, device_id)


async def reserve_daily_ad_reward(session: AsyncSession, device_id: str, cap: int) -> bool:
    """Atomically check-and-increment today's rewarded-ad grant count for a
    device. Returns whether this grant is allowed under `cap`.

    Accounts spec decision #2: this has to be a single database operation,
    not a read-then-write — two concurrent SSV callbacks (Google can and does
    retry delivery) must not both read "2 of 3 used" and both proceed. The
    `INSERT ... ON CONFLICT ... DO UPDATE ... WHERE` form below is the same
    UPSERT syntax on SQLite (3.35+) and Postgres, so one query string works
    on both: the `WHERE` on the `DO UPDATE` clause means a conflicting row
    that is already at `cap` is left untouched and **not** re-inserted either
    — the whole check-and-increment happens inside the database's own atomic
    statement execution, under whatever row lock the engine already takes for
    an UPSERT, with no explicit `SELECT ... FOR UPDATE` needed.
    """
    if cap <= 0:
        return False
    day = _today()
    result = cast(
        "CursorResult[Any]",
        await session.execute(
            text(
                """
                INSERT INTO ad_reward_daily_caps (id, device_id, day, count)
                VALUES (:id, :device_id, :day, 1)
                ON CONFLICT (device_id, day) DO UPDATE
                SET count = ad_reward_daily_caps.count + 1
                WHERE ad_reward_daily_caps.count < :cap
                """
            ),
            {"id": new_id(), "device_id": device_id, "day": day, "cap": cap},
        ),
    )
    return bool(result.rowcount == 1)


def ad_unit(settings: Settings, platform: str, purpose: str) -> str | None:
    specific = getattr(settings, f"admob_{platform}_{purpose}_ad_unit_id", None)
    fallback = (
        settings.admob_generate_ad_unit_id
        if purpose == "generate"
        else settings.admob_download_ad_unit_id
    )
    return specific or fallback


async def verify_callback(raw_query: str) -> dict[str, str]:
    """Verify Google's DER ECDSA signature over the untouched query prefix."""
    marker = "&signature="
    if raw_query.count(marker) != 1 or not raw_query.rsplit("&key_id=", 1)[-1].isdigit():
        raise InvalidAdCallback("missing signature or key id")
    signed, suffix = raw_query.split(marker, 1)
    if suffix.count("&key_id=") != 1:
        raise InvalidAdCallback("malformed signature")
    signature, key_id = suffix.split("&key_id=", 1)
    params = parse_qs(raw_query, strict_parsing=True)
    if any(len(v) != 1 for v in params.values()):
        raise InvalidAdCallback("duplicate callback parameter")

    global _keys, _keys_fetched_at
    now = datetime.now(UTC)
    if _keys_fetched_at is None or now - _keys_fetched_at > timedelta(hours=23):
        async with httpx.AsyncClient(timeout=5) as client:
            response = await client.get(KEYS_URL)
            response.raise_for_status()
            fetched = response.json()
        _keys = {str(k["keyId"]): str(k["pem"]) for k in fetched["keys"]}
        _keys_fetched_at = now
    pem = _keys.get(key_id)
    if pem is None:
        raise InvalidAdCallback("unknown key")
    try:
        padded = signature + "=" * (-len(signature) % 4)
        decoded = base64.urlsafe_b64decode(padded)
        key = serialization.load_pem_public_key(pem.encode())
        if not isinstance(key, ec.EllipticCurvePublicKey):
            raise InvalidAdCallback("wrong key type")
        key.verify(decoded, signed.encode(), ec.ECDSA(hashes.SHA256()))
    except (ValueError, InvalidSignature) as exc:
        raise InvalidAdCallback("invalid signature") from exc

    values = {k: v[0] for k, v in params.items()}
    required = {"custom_data", "ad_unit", "transaction_id", "timestamp", "reward_amount"}
    if not required.issubset(values) or not values["timestamp"].isdigit():
        raise InvalidAdCallback("missing callback value")
    timestamp = datetime.fromtimestamp(int(values["timestamp"]) / 1000, UTC)
    if abs(now - timestamp) > timedelta(hours=1):
        raise InvalidAdCallback("stale callback")
    if values["reward_amount"] != "1":
        raise InvalidAdCallback("unexpected reward amount")
    return values


async def complete_attempt(
    session: AsyncSession, values: dict[str, str], settings: Settings
) -> AdAttempt:
    attempt = await session.get(AdAttempt, values["custom_data"])
    if attempt is None:
        raise InvalidAdCallback("unknown attempt")
    device = await session.get(Device, attempt.device_id)
    if device is None:
        raise InvalidAdCallback("unknown device")
    expected = ad_unit(settings, device.platform, attempt.purpose)
    if not expected or values["ad_unit"] != expected.rsplit("/", 1)[-1]:
        raise InvalidAdCallback("wrong ad unit")
    if values.get("user_id") != attempt.device_id:
        raise InvalidAdCallback("wrong device")
    if datetime.now(UTC) - attempt.created_at > timedelta(hours=1):
        raise InvalidAdCallback("attempt expired")

    if session.bind is not None and session.bind.dialect.name != "sqlite":
        await session.execute(
            select(Device.id).where(Device.id == attempt.device_id).with_for_update()
        )
    if attempt.completed_at is not None:
        if attempt.transaction_id != values["transaction_id"]:
            raise InvalidAdCallback("attempt already completed")
        return attempt

    attempt.transaction_id = values["transaction_id"]
    attempt.completed_at = datetime.now(UTC)
    # Accounts spec decision #2: the caps are enforced right here,
    # atomically, alongside SSV verification — not by the client refusing to
    # start another ad, which a modified client could skip, and not by a
    # read-then-write count that two racing callbacks could both pass. Every
    # verified "generate" ad is one grant; the caps keep a free user's ad
    # credits below the cheapest plan's allowance.
    if attempt.purpose == "generate" and await reserve_ad_reward(
        session,
        attempt.device_id,
        settings.ad_reward_daily_cap,
        settings.ad_reward_weekly_cap,
    ):
        owner = (
            CreditOwner(user_id=attempt.user_id)
            if attempt.user_id is not None
            else CreditOwner(device_id=attempt.device_id)
        )
        before = await credits.balance(session, owner)
        session.add(
            CreditLedger(
                id=new_id(),
                device_id=owner.device_id,
                user_id=owner.user_id,
                delta=settings.ad_reward_grant_credits,
                reason=LedgerReason.AD_REWARD_GRANT,
                external_ref=values["transaction_id"],
                balance_after=before + settings.ad_reward_grant_credits,
            )
        )
    await session.flush()
    return attempt


async def consume_download(session: AsyncSession, device_id: str) -> bool:
    if session.bind is not None and session.bind.dialect.name != "sqlite":
        await session.execute(select(Device.id).where(Device.id == device_id).with_for_update())
    result = await session.execute(
        select(AdAttempt)
        .where(
            AdAttempt.device_id == device_id,
            AdAttempt.purpose == "download",
            AdAttempt.completed_at.is_not(None),
            AdAttempt.consumed_at.is_(None),
        )
        .order_by(AdAttempt.completed_at)
        .limit(1)
    )
    attempt = result.scalar_one_or_none()
    if attempt is None:
        return False
    attempt.consumed_at = datetime.now(UTC)
    await session.flush()
    return True
