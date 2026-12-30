"""`make-test-account` and `comp-pro`: signed-in free and Pro accounts for
testers, and comped Pro for a store reviewer.

The properties that matter: test accounts cannot be made in production, a
comped account really is Pro to the rest of the service, that Pro survives
the purchase sync a Restore tap triggers, and nobody can hand out comped Pro
through the admin API.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest
import respx
from httpx import Response
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings
from app.db.models import AdminTag, AuthProvider, OwnerKind, User
from app.services import admin, purchases, test_accounts
from app.services.purchases import is_subscribed

SUPABASE = "https://project.supabase.co"


def _configured(settings: Settings, env: str = "testing") -> Settings:
    return settings.model_copy(
        update={
            "env": env,
            "supabase_url": SUPABASE,
            "supabase_secret_key": SecretStr("sb_secret_test"),
            "revenuecat_server_api_key": SecretStr("rc-test-key"),
        }
    )


async def _tags(session: AsyncSession, user_id: str) -> set[str]:
    rows = await session.scalars(select(AdminTag.label).where(AdminTag.owner_id == user_id))
    return set(rows)


async def test_a_free_account_gets_a_confirmed_login_and_a_password(
    session: AsyncSession, settings: Settings
) -> None:
    with respx.mock() as mock:
        route = mock.post(f"{SUPABASE}/auth/v1/admin/users").mock(
            return_value=Response(200, json={"id": "sb-user-1"})
        )
        account = await test_accounts.create_test_account(
            session,
            _configured(settings),
            email=" Tester@Example.com ",
            pro=False,
            email_link=False,
        )
        await session.commit()

    sent = json.loads(route.calls[0].request.content)
    assert sent["email"] == "tester@example.com"
    assert sent["email_confirm"] is True
    assert sent["password"] == account.password and account.password

    user = await session.get(User, account.user_id)
    assert user is not None
    assert (user.provider, user.provider_subject) == (AuthProvider.SUPABASE, "sb-user-1")
    assert not is_subscribed(user)
    assert await _tags(session, account.user_id) == {test_accounts.TESTER_TAG}


async def test_a_pro_account_is_subscribed_and_tagged(
    session: AsyncSession, settings: Settings
) -> None:
    with respx.mock() as mock:
        mock.post(f"{SUPABASE}/auth/v1/admin/users").mock(
            return_value=Response(200, json={"id": "sb-user-2"})
        )
        account = await test_accounts.create_test_account(
            session, _configured(settings), email="pro@example.com", pro=True, email_link=False
        )
        await session.commit()

    user = await session.get(User, account.user_id)
    assert user is not None
    assert is_subscribed(user)
    assert user.subscription_product_id == settings.revenuecat_pro_monthly_id
    assert await _tags(session, account.user_id) == {
        test_accounts.TESTER_TAG,
        purchases.COMP_PRO_TAG,
    }


async def test_email_link_sends_a_supabase_invite_back_to_the_app(
    session: AsyncSession, settings: Settings
) -> None:
    with respx.mock() as mock:
        route = mock.post(f"{SUPABASE}/auth/v1/invite").mock(
            return_value=Response(200, json={"id": "sb-user-3"})
        )
        account = await test_accounts.create_test_account(
            session, _configured(settings), email="pro@example.com", pro=True, email_link=True
        )

    request = route.calls[0].request
    assert request.url.params["redirect_to"] == "photopilot://auth/callback"
    assert json.loads(request.content) == {"email": "pro@example.com"}
    assert account.password is None


async def test_an_invite_the_mailer_cannot_send_says_why(
    session: AsyncSession, settings: Settings
) -> None:
    with respx.mock() as mock:
        mock.post(f"{SUPABASE}/auth/v1/invite").mock(
            return_value=Response(400, json={"msg": "Email address not authorized"})
        )
        with pytest.raises(test_accounts.TestAccountError, match="email sender"):
            await test_accounts.create_test_account(
                session, _configured(settings), email="a@example.com", pro=True, email_link=True
            )


async def test_an_address_that_already_has_a_login_is_refused_clearly(
    session: AsyncSession, settings: Settings
) -> None:
    with respx.mock() as mock:
        mock.post(f"{SUPABASE}/auth/v1/admin/users").mock(
            return_value=Response(422, json={"error_code": "email_exists", "msg": "exists"})
        )
        with pytest.raises(test_accounts.TestAccountError, match="already has a Supabase login"):
            await test_accounts.create_test_account(
                session, _configured(settings), email="a@example.com", pro=False, email_link=False
            )


@pytest.mark.parametrize("env", ["staging", "production"])
async def test_it_refuses_to_run_outside_testing(
    session: AsyncSession, settings: Settings, env: str
) -> None:
    with pytest.raises(test_accounts.TestAccountError, match="refusing"):
        await test_accounts.create_test_account(
            session, _configured(settings, env), email="a@example.com", pro=True, email_link=False
        )


# --------------------------------------------------- surviving purchase sync


async def _pro_user(session: AsyncSession, settings: Settings) -> str:
    with respx.mock() as mock:
        mock.post(f"{SUPABASE}/auth/v1/admin/users").mock(
            return_value=Response(200, json={"id": "sb-pro"})
        )
        account = await test_accounts.create_test_account(
            session, settings, email="pro@example.com", pro=True, email_link=False
        )
    await session.commit()
    return account.user_id


def _no_subscriptions(mock: respx.MockRouter, user_id: str) -> None:
    mock.get(f"https://api.revenuecat.com/v1/subscribers/{user_id}").mock(
        return_value=Response(200, json={"subscriber": {"subscriptions": {}}})
    )


async def test_restore_on_a_test_account_keeps_its_comped_pro(
    session: AsyncSession, settings: Settings
) -> None:
    config = _configured(settings)
    user_id = await _pro_user(session, config)

    with respx.mock(assert_all_called=False) as mock:
        _no_subscriptions(mock, user_id)
        _, subscribed = await purchases.sync_purchases(session, user_id, config)

    assert subscribed is True


async def test_comped_pro_still_ends_at_its_expiry(
    session: AsyncSession, settings: Settings
) -> None:
    config = _configured(settings)
    user_id = await _pro_user(session, config)
    user = await session.get(User, user_id)
    assert user is not None
    user.subscription_expires_at = datetime.now(UTC) - timedelta(days=1)
    await session.commit()

    with respx.mock(assert_all_called=False) as mock:
        _no_subscriptions(mock, user_id)
        _, subscribed = await purchases.sync_purchases(session, user_id, config)

    assert subscribed is False


async def test_the_admin_api_cannot_hand_out_comped_pro(
    session: AsyncSession, settings: Settings
) -> None:
    user_id = await _pro_user(session, _configured(settings))
    owner = admin.OwnerRef(OwnerKind.USER, user_id)
    for actor in ("ops@photopilot.art", "cli:pretending"):
        with pytest.raises(admin.AdminActionError):
            await admin.add_tag(
                session, owner, label=purchases.COMP_PRO_TAG, note=None, actor=actor
            )


async def test_the_admin_api_cannot_make_a_sandbox_tester(
    session: AsyncSession, settings: Settings
) -> None:
    user_id = await _pro_user(session, _configured(settings))
    owner = admin.OwnerRef(OwnerKind.USER, user_id)
    with pytest.raises(admin.AdminActionError):
        await admin.add_tag(
            session,
            owner,
            label=purchases.SANDBOX_TESTER_TAG,
            note=None,
            actor="ops@photopilot.art",
        )


# ------------------------------------------------------------ store reviewer


async def test_comp_pro_needs_explicit_confirmation_in_production(
    session: AsyncSession, settings: Settings
) -> None:
    production = _configured(settings, "production")
    with pytest.raises(test_accounts.TestAccountError, match="confirm-production"):
        await test_accounts.comp_pro_account(
            session,
            production,
            supabase_user_id="sb-reviewer",
            email="reviewer@photopilot.art",
            days=365,
            reason="Play review",
            confirm_production=False,
        )


async def test_comp_pro_makes_a_never_signed_in_reviewer_pro(
    session: AsyncSession, settings: Settings
) -> None:
    production = _configured(settings, "production")
    user_id, expires = await test_accounts.comp_pro_account(
        session,
        production,
        supabase_user_id="sb-reviewer",
        email="Reviewer@PhotoPilot.art",
        days=365,
        reason="Play review",
        confirm_production=True,
    )
    await session.commit()

    user = await session.get(User, user_id)
    assert user is not None
    assert (user.provider_subject, user.email) == ("sb-reviewer", "reviewer@photopilot.art")
    assert is_subscribed(user)
    assert expires > datetime.now(UTC) + timedelta(days=360)

    # Running it again is harmless: same account, still Pro, no second tag.
    again, _ = await test_accounts.comp_pro_account(
        session,
        production,
        supabase_user_id="sb-reviewer",
        email=None,
        days=365,
        reason="Play review",
        confirm_production=True,
    )
    await session.commit()
    assert again == user_id
    assert await _tags(session, user_id) == {purchases.COMP_PRO_TAG}

    # And it survives a Restore in production.
    with respx.mock(assert_all_called=False) as mock:
        _no_subscriptions(mock, user_id)
        _, subscribed = await purchases.sync_purchases(session, user_id, production)
    assert subscribed is True
