"""`sandbox-tester`: one account's store TEST purchases count in production as
if they were real; everyone else's still do not (`services/purchases.py`)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import respx
from httpx import Response
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.services import purchases, test_accounts


def _production(settings: Settings) -> Settings:
    return settings.model_copy(
        update={"env": "production", "revenuecat_server_api_key": SecretStr("server-only-test-key")}
    )


def _sandbox_weekly(settings: Settings) -> dict:
    expiry = (datetime.now(UTC) + timedelta(days=7)).isoformat()
    return {
        "subscriber": {
            "non_subscriptions": {},
            "subscriptions": {
                f"{settings.revenuecat_pro_weekly_id}:weekly": {
                    "expires_date": expiry,
                    "is_sandbox": True,
                    "refunded_at": None,
                }
            },
        }
    }


async def _sync(session: AsyncSession, user_id: str, config: Settings) -> tuple[int, bool]:
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
            return_value=Response(200, json=_sandbox_weekly(config))
        )
        result = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
    return result


@pytest.mark.asyncio
async def test_production_ignores_a_test_purchase_from_an_untagged_account(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    _, subscribed = await _sync(session, user_id, _production(settings))
    assert subscribed is False


@pytest.mark.asyncio
async def test_production_counts_a_test_purchase_from_a_sandbox_tester(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    config = _production(settings)
    await test_accounts.make_sandbox_tester(
        session, config, user_id=user_id, reason="owner QA", confirm_production=True
    )
    await session.commit()

    balance, subscribed = await _sync(session, user_id, config)
    assert subscribed is True
    assert balance == config.pro_weekly_grant_credits


@pytest.mark.asyncio
async def test_sandbox_tester_needs_confirmation_in_production(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    with pytest.raises(test_accounts.TestAccountError):
        await test_accounts.make_sandbox_tester(
            session, _production(settings), user_id=user_id, reason="x", confirm_production=False
        )


@pytest.mark.asyncio
async def test_sandbox_tester_refuses_an_unknown_user(
    session: AsyncSession, settings: Settings
) -> None:
    with pytest.raises(test_accounts.TestAccountError):
        await test_accounts.make_sandbox_tester(
            session, settings, user_id="nobody", reason="x", confirm_production=True
        )
