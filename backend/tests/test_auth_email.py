"""Supabase's Send Email hook: auth emails carry a 6-digit code and a link, go
out through Brevo, and only for requests Supabase actually signed."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time
from collections.abc import AsyncIterator
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
import respx
from httpx import Response
from pydantic import SecretStr

from app.config import Settings, get_settings
from app.db.base import Base
from app.main import create_app
from app.services import auth_email

KEY = b"0123456789abcdef0123456789abcdef"
SECRET = "v1,whsec_" + base64.b64encode(KEY).decode()
SUPABASE = "https://project.supabase.co"


def _sign(body: bytes, *, msg_id: str = "msg_1", ts: int | None = None) -> dict[str, str]:
    timestamp = str(ts if ts is not None else int(time.time()))
    digest = hmac.new(KEY, f"{msg_id}.{timestamp}.".encode() + body, hashlib.sha256).digest()
    return {
        "webhook-id": msg_id,
        "webhook-timestamp": timestamp,
        "webhook-signature": "v1," + base64.b64encode(digest).decode(),
        "content-type": "application/json",
    }


def _payload(action: str = "signup", **email_data: str) -> dict[str, object]:
    return {
        "user": {"id": "u1", "email": "person@example.com"},
        "email_data": {
            "token": "482913",
            "token_hash": "pkce_abc123",
            "redirect_to": "photopilot://auth/callback",
            "email_action_type": action,
            "site_url": "photopilot://",
            **email_data,
        },
    }


def _configured(settings: Settings) -> Settings:
    return settings.model_copy(
        update={
            "supabase_url": SUPABASE,
            "supabase_email_hook_secret": SecretStr(SECRET),
            "brevo_api_key": SecretStr("xkeysib-test"),
        }
    )


# ------------------------------------------------------------ the signature


def test_a_correctly_signed_request_verifies() -> None:
    body = b'{"x":1}'
    headers = _sign(body)
    auth_email.verify_signature(
        SECRET,
        message_id=headers["webhook-id"],
        timestamp=headers["webhook-timestamp"],
        signature=headers["webhook-signature"],
        body=body,
    )


@pytest.mark.parametrize(
    ("body", "tamper"),
    [
        (b'{"x":1}', {"body": b'{"x":2}'}),
        (b'{"x":1}', {"timestamp_offset": -3600}),
        (b'{"x":1}', {"signature": "v1,AAAA"}),
    ],
)
def test_a_tampered_stale_or_forged_request_is_refused(
    body: bytes, tamper: dict[str, object]
) -> None:
    ts = int(time.time()) + int(tamper.get("timestamp_offset", 0))  # type: ignore[call-overload]
    headers = _sign(body, ts=ts)
    with pytest.raises(auth_email.HookSignatureError):
        auth_email.verify_signature(
            SECRET,
            message_id=headers["webhook-id"],
            timestamp=headers["webhook-timestamp"],
            signature=str(tamper.get("signature", headers["webhook-signature"])),
            body=tamper.get("body", body),  # type: ignore[arg-type]
        )


# -------------------------------------------------------------- the message


def test_a_signup_email_carries_the_code_and_a_verify_link(settings: Settings) -> None:
    email = auth_email.build_email(_payload(), _configured(settings))

    assert email.to == "person@example.com"
    assert "482913" in email.html and "482913" in email.text
    assert "10 minutes" in email.html and "10 minutes" in email.text

    link = next(part for part in email.text.split() if part.startswith("https://"))
    parsed = urlparse(link)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == f"{SUPABASE}/auth/v1/verify"
    assert parse_qs(parsed.query) == {
        "token": ["pkce_abc123"],
        "type": ["signup"],
        "redirect_to": ["photopilot://auth/callback"],
    }


def test_an_email_change_goes_to_the_new_address(settings: Settings) -> None:
    payload = _payload("email_change")
    payload["user"] = {"id": "u1", "email": "old@example.com", "new_email": "new@example.com"}
    assert auth_email.build_email(payload, _configured(settings)).to == "new@example.com"


def test_an_unknown_action_is_refused(settings: Settings) -> None:
    with pytest.raises(ValueError):
        auth_email.build_email(_payload("mystery"), _configured(settings))


# ------------------------------------------------------------- the endpoint


@pytest_asyncio.fixture
async def hook_client(settings: Settings) -> AsyncIterator[httpx.AsyncClient]:
    get_settings.cache_clear()
    application = create_app(_configured(settings))
    async with application.state.services.engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    transport = httpx.ASGITransport(app=application)
    try:
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            yield c
    finally:
        await application.state.services.engine.dispose()


async def test_a_signed_hook_call_sends_through_brevo(hook_client: httpx.AsyncClient) -> None:
    body = json.dumps(_payload()).encode()
    with respx.mock(assert_all_called=True) as mock:
        brevo = mock.post(auth_email.BREVO_SEND_URL).mock(
            return_value=Response(201, json={"messageId": "m1"})
        )
        response = await hook_client.post(
            "/v1/hooks/supabase/send-email", content=body, headers=_sign(body)
        )

    assert response.status_code == 200, response.text
    assert response.json() == {}
    sent = brevo.calls[0].request
    assert sent.headers["api-key"] == "xkeysib-test"
    message = json.loads(sent.content)
    assert message["to"] == [{"email": "person@example.com"}]
    assert "482913" in message["textContent"]


async def test_an_unsigned_hook_call_sends_nothing(hook_client: httpx.AsyncClient) -> None:
    body = json.dumps(_payload()).encode()
    with respx.mock(assert_all_called=False) as mock:
        brevo = mock.post(auth_email.BREVO_SEND_URL)
        response = await hook_client.post(
            "/v1/hooks/supabase/send-email",
            content=body,
            headers={"content-type": "application/json"},
        )

    assert response.status_code == 401
    assert not brevo.called


async def test_a_brevo_failure_is_reported_to_supabase(hook_client: httpx.AsyncClient) -> None:
    body = json.dumps(_payload()).encode()
    with respx.mock() as mock:
        mock.post(auth_email.BREVO_SEND_URL).mock(return_value=Response(401, json={}))
        response = await hook_client.post(
            "/v1/hooks/supabase/send-email", content=body, headers=_sign(body)
        )

    assert response.status_code == 502
    assert response.json()["error"]["http_code"] == 502


async def test_the_hook_is_not_mounted_until_configured(client: httpx.AsyncClient) -> None:
    response = await client.post("/v1/hooks/supabase/send-email", content=b"{}")
    assert response.status_code == 404


# ------------------------------------------------------------- the fallback


def _message() -> auth_email.AuthEmail:
    return auth_email.AuthEmail(to="person@example.com", subject="s", html="<p>h</p>", text="t")


def _with_fallback(settings: Settings, *, brevo: bool = True) -> Settings:
    return _configured(settings).model_copy(
        update={
            "brevo_api_key": SecretStr("xkeysib-test") if brevo else None,
            "resend_api_key": SecretStr("re_test"),
        }
    )


async def test_brevo_goes_first_and_resend_is_not_touched(settings: Settings) -> None:
    with respx.mock(assert_all_called=False) as mock:
        mock.post(auth_email.BREVO_SEND_URL).mock(return_value=Response(201, json={}))
        fallback = mock.post(auth_email.RESEND_SEND_URL)
        assert await auth_email.send(_message(), _with_fallback(settings)) == "brevo"
    assert not fallback.called


async def test_a_brevo_failure_falls_back_to_resend(settings: Settings) -> None:
    with respx.mock() as mock:
        mock.post(auth_email.BREVO_SEND_URL).mock(return_value=Response(401, json={}))
        fallback = mock.post(auth_email.RESEND_SEND_URL).mock(
            return_value=Response(200, json={"id": "e1"})
        )
        assert await auth_email.send(_message(), _with_fallback(settings)) == "resend"

    sent = fallback.calls[0].request
    assert sent.headers["authorization"] == "Bearer re_test"
    body = json.loads(sent.content)
    assert body["from"] == "PhotoPilot <no-reply@photopilot.art>"
    assert body["to"] == ["person@example.com"]


async def test_resend_alone_is_enough(settings: Settings) -> None:
    with respx.mock() as mock:
        mock.post(auth_email.RESEND_SEND_URL).mock(return_value=Response(200, json={"id": "e1"}))
        assert await auth_email.send(_message(), _with_fallback(settings, brevo=False)) == "resend"


async def test_both_failing_reports_both(settings: Settings) -> None:
    with respx.mock() as mock:
        mock.post(auth_email.BREVO_SEND_URL).mock(return_value=Response(500))
        mock.post(auth_email.RESEND_SEND_URL).mock(return_value=Response(403))
        with pytest.raises(auth_email.EmailSendError, match=r"brevo.*resend"):
            await auth_email.send(_message(), _with_fallback(settings))
