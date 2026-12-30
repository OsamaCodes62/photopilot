"""Supabase Auth's emails, sent through Brevo (Resend as fallback) — the
"Send Email" auth hook.

With the hook enabled (Supabase dashboard → Authentication → Hooks → Send
Email → HTTPS, pointed at `POST /v1/hooks/supabase/send-email`), Supabase no
longer sends any auth email itself. It calls this service with the user and
the one-time credentials instead, and this sends the message: a 6-digit code
the person can type into the app, and a link that does the same thing.

Why both: the link is the familiar path, but it only completes on the phone
that asked (the app uses PKCE, see mobile `commerce/signIn.ts`), and some mail
apps open links in a browser that cannot hand off to the app at all. The code
works anywhere the person can read their email.

The link is Supabase's own verify endpoint, not a `photopilot://` URL: mail
clients (Gmail among them) refuse to make a custom-scheme link clickable.
Supabase verifies the token and then redirects to the app's scheme.

Requests are authenticated with the Standard Webhooks signature Supabase
signs them with; an unsigned or stale request is refused before anything is
sent, so the endpoint cannot be used to email arbitrary addresses.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import httpx

from app.config import Settings
from app.logging import get_logger
from app.services import email_template

_log = get_logger(__name__)

BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email"
RESEND_SEND_URL = "https://api.resend.com/emails"
#: Standard Webhooks' own replay window.
SIGNATURE_TOLERANCE_S = 300


class HookSignatureError(Exception):
    """The request was not signed by this project's Supabase hook secret."""


class EmailSendError(Exception):
    """Brevo did not accept the message."""


def verify_signature(
    secret: str,
    *,
    message_id: str,
    timestamp: str,
    signature: str,
    body: bytes,
    now: float | None = None,
) -> None:
    """Standard Webhooks verification (https://www.standardwebhooks.com).

    `secret` is the dashboard's `v1,whsec_<base64>`; the signature header is
    a space-separated list of `v1,<base64 hmac>` entries.
    """
    try:
        key = base64.b64decode(secret.removeprefix("v1,").removeprefix("whsec_"))
        sent_at = int(timestamp)
    except (ValueError, TypeError) as exc:
        raise HookSignatureError("malformed secret or timestamp") from exc
    if abs((now if now is not None else time.time()) - sent_at) > SIGNATURE_TOLERANCE_S:
        raise HookSignatureError("timestamp outside the tolerance window")

    signed = f"{message_id}.{timestamp}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    for entry in signature.split():
        version, _, value = entry.partition(",")
        if version == "v1" and hmac.compare_digest(value, expected):
            return
    raise HookSignatureError("no matching signature")


@dataclass(frozen=True, slots=True)
class AuthEmail:
    to: str
    subject: str
    html: str
    text: str


#: Subject, heading and one line of explanation per Supabase action type.
_COPY: dict[str, tuple[str, str, str]] = {
    "signup": (
        "Confirm your PhotoPilot account",
        "Confirm your email",
        "Enter this code in PhotoPilot to finish creating your account.",
    ),
    "recovery": (
        "Reset your PhotoPilot password",
        "Reset your password",
        "Enter this code in PhotoPilot to choose a new password.",
    ),
    "invite": (
        "You're invited to PhotoPilot",
        "Your PhotoPilot account is ready",
        "Open the link on your phone to sign in.",
    ),
    "magiclink": (
        "Your PhotoPilot sign-in link",
        "Sign in to PhotoPilot",
        "Enter this code in PhotoPilot to sign in.",
    ),
    "email": (
        "Your PhotoPilot sign-in code",
        "Sign in to PhotoPilot",
        "Enter this code in PhotoPilot to sign in.",
    ),
    "email_change": (
        "Confirm your new PhotoPilot email",
        "Confirm your new email",
        "Enter this code in PhotoPilot to confirm the change.",
    ),
    "reauthentication": (
        "Your PhotoPilot verification code",
        "Confirm it's you",
        "Enter this code in PhotoPilot to continue.",
    ),
}


#: Supabase's own template names (Authentication → Email Templates) for each
#: action, for `supabase_templates` below.
SUPABASE_TEMPLATE_NAMES: dict[str, str] = {
    "signup": "Confirm signup",
    "invite": "Invite user",
    "magiclink": "Magic Link",
    "email_change": "Change Email Address",
    "recovery": "Reset Password",
    "reauthentication": "Reauthentication",
}


def supabase_templates() -> dict[str, tuple[str, str]]:
    """The same branded emails, as Supabase dashboard templates: `{{ .Token }}`
    for the code and `{{ .ConfirmationURL }}` for the link, which Supabase
    fills in itself. For a project still on Supabase's built-in mailer, before
    the Send Email hook is on — with the hook on, Supabase ignores these.
    Returns {action: (subject, html)}."""
    out: dict[str, tuple[str, str]] = {}
    for action in SUPABASE_TEMPLATE_NAMES:
        subject, heading, explanation = _COPY[action]
        link = None if action == "reauthentication" else "{{ .ConfirmationURL }}"
        out[action] = (subject, _html(heading, explanation, "{{ .Token }}", link))
    return out


def build_email(payload: dict[str, Any], settings: Settings) -> AuthEmail:
    """The message for one hook call. Raises `ValueError` on a payload that
    names no recipient or an action this does not know."""
    user = payload.get("user") or {}
    data = payload.get("email_data") or {}
    action = data.get("email_action_type")
    if action not in _COPY:
        raise ValueError(f"unsupported email_action_type: {action!r}")
    # An email change confirms the NEW address; everything else goes to the
    # account's own.
    to = (user.get("new_email") if action == "email_change" else None) or user.get("email")
    if not isinstance(to, str) or "@" not in to:
        raise ValueError("payload has no recipient address")

    subject, heading, explanation = _COPY[action]
    code = str(data.get("token") or "")
    link = _verify_link(data, action, settings)
    return AuthEmail(
        to=to,
        subject=subject,
        html=_html(heading, explanation, code, link),
        text=_text(heading, explanation, code, link),
    )


def _verify_link(data: dict[str, Any], action: str, settings: Settings) -> str | None:
    token_hash = data.get("token_hash")
    if action == "reauthentication" or not token_hash or not settings.supabase_url:
        return None
    query = {"token": token_hash, "type": action}
    if data.get("redirect_to"):
        query["redirect_to"] = data["redirect_to"]
    return f"{settings.supabase_url.rstrip('/')}/auth/v1/verify?{urlencode(query)}"


def _html(heading: str, explanation: str, code: str, link: str | None) -> str:
    return email_template.render(heading=heading, explanation=explanation, code=code, link=link)


def _text(heading: str, explanation: str, code: str, link: str | None) -> str:
    lines = ["PHOTOPILOT", "", heading, "", explanation]
    if code:
        lines += [
            "",
            f"Your code: {code}",
            f"It expires in {email_template.CODE_VALID_MINUTES} minutes.",
        ]
    if link:
        lines += [
            "",
            "Or open this link on the phone you used PhotoPilot on:",
            link,
        ]
    lines += [
        "",
        "If you didn't ask for this, you can ignore this email; nothing changes"
        " until the code is used.",
        "",
        "photopilot.art",
    ]
    return "\n".join(lines)


async def send(email: AuthEmail, settings: Settings) -> str:
    """Send through Brevo, falling back to Resend when Brevo is unset or
    refuses. Returns the provider that accepted it; raises `EmailSendError`
    only when every configured provider failed."""
    senders = [
        (name, send_with, key)
        for name, send_with, key in (
            ("brevo", _send_brevo, settings.brevo_api_key),
            ("resend", _send_resend, settings.resend_api_key),
        )
        if key is not None
    ]
    if not senders:
        raise EmailSendError("no email provider is configured")
    failures: list[str] = []
    for name, send_with, key in senders:
        try:
            await send_with(email, settings, key.get_secret_value())
        except EmailSendError as exc:
            failures.append(f"{name}: {exc}")
            continue
        if failures:
            _log.warning("auth_email.fell_back", provider=name, failed=failures)
        return name
    raise EmailSendError("; ".join(failures))


async def _send_brevo(email: AuthEmail, settings: Settings, key: str) -> None:
    await _post(
        "Brevo",
        BREVO_SEND_URL,
        headers={"api-key": key},
        json={
            "sender": {"name": settings.email_sender_name, "email": settings.email_sender_address},
            "to": [{"email": email.to}],
            "subject": email.subject,
            "htmlContent": email.html,
            "textContent": email.text,
        },
    )


async def _send_resend(email: AuthEmail, settings: Settings, key: str) -> None:
    await _post(
        "Resend",
        RESEND_SEND_URL,
        headers={"Authorization": f"Bearer {key}"},
        json={
            "from": f"{settings.email_sender_name} <{settings.email_sender_address}>",
            "to": [email.to],
            "subject": email.subject,
            "html": email.html,
            "text": email.text,
        },
    )


async def _post(provider: str, url: str, *, headers: dict[str, str], json: dict[str, Any]) -> None:
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.post(url, headers=headers, json=json)
    except httpx.HTTPError as exc:
        raise EmailSendError(f"{provider} is unreachable: {type(exc).__name__}") from exc
    if response.status_code not in (200, 201, 202):
        raise EmailSendError(f"{provider} refused the message ({response.status_code})")
