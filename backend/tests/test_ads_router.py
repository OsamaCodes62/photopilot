"""/v1/ads reports paid-ad usage against both caps, and will not start a
paid ad that could not pay."""

from __future__ import annotations

import httpx
import pytest

from app.config import Settings
from app.services import ads
from tests.test_accounts import _attest_device


@pytest.mark.asyncio
async def test_progress_reports_usage_and_a_capped_device_cannot_start_an_ad(
    client: httpx.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ads, "ad_unit", lambda *_: "ca-app-pub-x/12345")
    headers = await _attest_device(client, "ads-router-device")

    usage = {"value": (0, 0)}

    async def fake_usage(session: object, device_id: str) -> tuple[int, int]:
        return usage["value"]

    monkeypatch.setattr(ads, "reward_usage", fake_usage)

    progress = (await client.get("/v1/ads/progress", headers=headers)).json()
    assert progress["ads_today"] == 0
    assert progress["daily_cap"] == settings.ad_reward_daily_cap
    assert progress["weekly_cap"] == settings.ad_reward_weekly_cap
    assert progress["grant_credits"] == settings.ad_reward_grant_credits

    started = await client.post("/v1/ads/attempts", json={"purpose": "generate"}, headers=headers)
    assert started.status_code == 200, started.text

    usage["value"] = (settings.ad_reward_daily_cap, settings.ad_reward_daily_cap)
    today = await client.post("/v1/ads/attempts", json={"purpose": "generate"}, headers=headers)
    assert today.status_code == 429

    usage["value"] = (0, settings.ad_reward_weekly_cap)
    week = await client.post("/v1/ads/attempts", json={"purpose": "generate"}, headers=headers)
    assert week.status_code == 429
