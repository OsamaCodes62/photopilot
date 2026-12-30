"""Opt-in rewarded-ad sessions; only Google's signed callback grants rewards."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from app.config import Settings
from app.db.models import AdAttempt, Device
from app.deps import DeviceDep, OwnerDep, ServicesDep, SessionDep
from app.ids import new_id
from app.services import ads, credits
from app.services.purchases import is_subscribed, subscriber_entity

router = APIRouter(prefix="/v1/ads", tags=["ads"])


class AttemptCreate(BaseModel):
    purpose: Literal["generate", "download"]


@router.post("/attempts")
async def create_attempt(
    payload: AttemptCreate,
    device_id: DeviceDep,
    owner: OwnerDep,
    session: SessionDep,
    container: ServicesDep,
) -> dict[str, str]:
    device = await session.get(Device, device_id)
    subscribed_entity = await subscriber_entity(session, owner)
    if device is None or is_subscribed(subscribed_entity):
        raise HTTPException(403, "Ads are for free-tier users")
    unit = ads.ad_unit(container.settings, device.platform, payload.purpose)
    if not unit:
        raise HTTPException(503, "Rewarded ads are not configured")
    if payload.purpose == "generate":
        # Not the gate — `complete_attempt` enforces the caps on the signed
        # callback — but nobody should sit through an ad that cannot pay.
        today, this_week = await ads.reward_usage(session, device_id)
        if this_week >= container.settings.ad_reward_weekly_cap:
            raise HTTPException(429, "You've earned this week's ad credits")
        if today >= container.settings.ad_reward_daily_cap:
            raise HTTPException(429, "You've earned today's ad credits")
    # `owner.user_id` is captured now, at attempt creation, because AdMob's
    # SSV callback (`complete_attempt`) carries no bearer token at all — this
    # is the only point in the flow that knows whether the watcher was signed
    # in, and therefore whose balance the eventual reward belongs to.
    attempt = AdAttempt(
        id=new_id(), device_id=device_id, user_id=owner.user_id, purpose=payload.purpose
    )
    session.add(attempt)
    await session.commit()
    return {"attempt_id": attempt.id, "ad_unit_id": unit, "device_id": device_id}


async def _usage(session: SessionDep, device_id: str, settings: Settings) -> dict[str, int]:
    """Paid ads used against both caps — the server's word on how many more
    the client may offer today and this week."""
    today, this_week = await ads.reward_usage(session, device_id)
    return {
        "ads_today": today,
        "ads_this_week": this_week,
        "daily_cap": settings.ad_reward_daily_cap,
        "weekly_cap": settings.ad_reward_weekly_cap,
        "grant_credits": settings.ad_reward_grant_credits,
    }


@router.get("/attempts/{attempt_id}")
async def attempt_status(
    attempt_id: str,
    device_id: DeviceDep,
    owner: OwnerDep,
    session: SessionDep,
    container: ServicesDep,
) -> dict[str, int | bool]:
    attempt = await session.get(AdAttempt, attempt_id)
    if attempt is None or attempt.device_id != device_id:
        raise HTTPException(404, "Attempt not found")
    return {
        "completed": attempt.completed_at is not None,
        "credits": await credits.balance(session, owner),
        **await _usage(session, device_id, container.settings),
    }


@router.get("/progress")
async def progress(
    device_id: DeviceDep, owner: OwnerDep, session: SessionDep, container: ServicesDep
) -> dict[str, int]:
    return {
        "credits": await credits.balance(session, owner),
        **await _usage(session, device_id, container.settings),
    }


@router.post("/download/consume")
async def download_consume(device_id: DeviceDep, session: SessionDep) -> dict[str, bool]:
    allowed = await ads.consume_download(session, device_id)
    await session.commit()
    return {"allowed": allowed}


@router.get("/admob-ssv")
async def admob_ssv(
    request: Request, session: SessionDep, container: ServicesDep
) -> dict[str, bool]:
    """Always acknowledge with 200 — AdMob's own console "Verify URL" step
    (support.google.com/admob/answer/9603226) sends a genuinely signed test
    callback whose custom_data never matches a real AdAttempt, and Google's
    docs model this as "receive the callback, decide the reward yourself,"
    not "reject the HTTP request." A non-2xx here only affects whether Google
    retries delivery — it was never the gate that decides whether a reward is
    granted; `complete_attempt` alone decides that, and this catch never lets
    a request that failed to reach it grant one.
    """
    try:
        values = await ads.verify_callback(request.scope["query_string"].decode("ascii"))
        await ads.complete_attempt(session, values, container.settings)
        await session.commit()
    except (ads.InvalidAdCallback, UnicodeError, ValueError):
        return {"ok": False}
    return {"ok": True}
