from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import respx
from httpx import Response
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.services import credits, purchases


@pytest.mark.asyncio
async def test_store_sync_grants_each_transaction_once_and_activates_pro(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    expiry = (datetime.now(UTC) + timedelta(days=30)).isoformat()
    payload = {
        "subscriber": {
            "non_subscriptions": {
                settings.revenuecat_credit_pack_5_id: [{"id": "store-tx-1", "is_sandbox": False}]
            },
            "subscriptions": {
                settings.revenuecat_pro_monthly_id: {
                    "expires_date": expiry,
                    "is_sandbox": False,
                    "refunded_at": None,
                }
            },
        }
    }
    config = settings.model_copy(
        update={"revenuecat_server_api_key": SecretStr("server-only-test-key")}
    )
    owner = credits.CreditOwner(user_id=user_id)
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
            return_value=Response(200, json=payload)
        )
        first = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
        second = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
    # The pack lands first, then the new subscription's first-period Pro grant
    # (plan/16 §5.1) WIPES it: under ADR-003 A5 a recurring allowance replaces
    # the balance rather than adding to it, and that applies to every credit
    # regardless of where it came from — including ones just bought.
    #
    # So the end state is exactly one period's Pro allowance, not
    # pack + allowance. The grant still lands once and not twice, by the same
    # `uq_ledger_user_grant_period` idempotency the free tier relies on.
    expected = config.pro_monthly_grant_credits
    assert first == second == (expected, True)
    assert await credits.balance(session, owner) == expected


@pytest.mark.parametrize(
    ("product_id_attr", "grant_attr"),
    [
        ("revenuecat_pro_weekly_id", "pro_weekly_grant_credits"),
        ("revenuecat_pro_monthly_id", "pro_monthly_grant_credits"),
        ("revenuecat_pro_quarterly_id", "pro_quarterly_grant_credits"),
        ("revenuecat_pro_yearly_id", "pro_yearly_grant_credits"),
    ],
)
@pytest.mark.asyncio
async def test_store_sync_grants_the_subscribed_products_own_per_tier_amount(
    session: AsyncSession,
    settings: Settings,
    user_id: str,
    product_id_attr: str,
    grant_attr: str,
) -> None:
    """plan/16-pricing-and-margin.md §5 — each of the three subscription
    products grants its own credit amount (28/75/260), not one flat number
    shared by every tier."""
    config = settings.model_copy(
        update={"revenuecat_server_api_key": SecretStr("server-only-test-key")}
    )
    product_id = getattr(config, product_id_attr)
    expected_grant = getattr(config, grant_attr)
    expiry = (datetime.now(UTC) + timedelta(days=30)).isoformat()
    payload = {
        "subscriber": {
            "non_subscriptions": {},
            "subscriptions": {
                product_id: {
                    "expires_date": expiry,
                    "is_sandbox": False,
                    "refunded_at": None,
                }
            },
        }
    }
    owner = credits.CreditOwner(user_id=user_id)
    initial = await credits.balance(session, owner)
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
            return_value=Response(200, json=payload)
        )
        balance, subscribed = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
    assert subscribed is True
    assert balance == initial + expected_grant
    assert await credits.balance(session, owner) == initial + expected_grant


@pytest.mark.asyncio
async def test_store_sync_matches_a_play_subscription_keyed_with_its_base_plan(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    """RevenueCat names a Google Play subscription `<subscriptionId>:<basePlanId>`
    (`photopilot_pro_yearly:yearly`); it is still the yearly tier."""
    config = settings.model_copy(
        update={"revenuecat_server_api_key": SecretStr("server-only-test-key")}
    )
    expiry = (datetime.now(UTC) + timedelta(days=365)).isoformat()
    payload = {
        "subscriber": {
            "non_subscriptions": {},
            "subscriptions": {
                f"{config.revenuecat_pro_yearly_id}:yearly": {
                    "expires_date": expiry,
                    "is_sandbox": False,
                    "refunded_at": None,
                }
            },
        }
    }
    owner = credits.CreditOwner(user_id=user_id)
    initial = await credits.balance(session, owner)
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
            return_value=Response(200, json=payload)
        )
        balance, subscribed = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
    assert subscribed is True
    assert balance == initial + config.pro_yearly_grant_credits


@pytest.mark.asyncio
async def test_store_sync_does_not_double_grant_a_repeat_sync_in_the_same_period(
    session: AsyncSession, settings: Settings, user_id: str
) -> None:
    """The `uq_ledger_user_grant_period` unique constraint behind
    `ensure_period_grant` still holds once the grant amount is looked up
    per-tier rather than read off one flat setting — a second sync within the
    same period must not grant `pro_quarterly_grant_credits` twice."""
    config = settings.model_copy(
        update={"revenuecat_server_api_key": SecretStr("server-only-test-key")}
    )
    expiry = (datetime.now(UTC) + timedelta(days=90)).isoformat()
    payload = {
        "subscriber": {
            "non_subscriptions": {},
            "subscriptions": {
                config.revenuecat_pro_quarterly_id: {
                    "expires_date": expiry,
                    "is_sandbox": False,
                    "refunded_at": None,
                }
            },
        }
    }
    owner = credits.CreditOwner(user_id=user_id)
    initial = await credits.balance(session, owner)
    with respx.mock(assert_all_called=False) as mock:
        mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
            return_value=Response(200, json=payload)
        )
        first = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
        second = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
        third = await purchases.sync_purchases(session, user_id, config)
        await session.commit()
    expected = initial + config.pro_quarterly_grant_credits
    assert first == second == third == (expected, True)
    assert await credits.balance(session, owner) == expected
