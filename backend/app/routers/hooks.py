"""Inbound hooks from services this API trusts by signature, not by bearer.

`POST /v1/hooks/supabase/send-email` — Supabase Auth's Send Email hook; see
`app/services/auth_email.py`. Mounted only when the hook secret and a sender
(Brevo, or its Resend fallback) are configured, like the admin API: an
environment that has not opted in answers 404 rather than an endpoint that
can never succeed.

The response shape is Supabase's: `{}` on success, or
`{"error": {"http_code": ..., "message": ...}}`, which Supabase relays to the
app — so a Brevo failure surfaces as a sign-up error rather than a silent
"check your email" for an email that was never sent.
"""

from __future__ import annotations

import json

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse

from app.config import Settings
from app.deps import ServicesDep
from app.logging import get_logger
from app.services import auth_email

router = APIRouter(prefix="/v1/hooks", tags=["hooks"])
_log = get_logger(__name__)


def install(app: FastAPI, settings: Settings) -> None:
    has_sender = settings.brevo_api_key is not None or settings.resend_api_key is not None
    if settings.supabase_email_hook_secret is not None and has_sender:
        app.include_router(router)


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status, content={"error": {"http_code": status, "message": message}}
    )


@router.post("/supabase/send-email")
async def supabase_send_email(request: Request, container: ServicesDep) -> JSONResponse:
    settings = container.settings
    assert settings.supabase_email_hook_secret is not None  # mounted only when set
    body = await request.body()
    try:
        auth_email.verify_signature(
            settings.supabase_email_hook_secret.get_secret_value(),
            message_id=request.headers.get("webhook-id", ""),
            timestamp=request.headers.get("webhook-timestamp", ""),
            signature=request.headers.get("webhook-signature", ""),
            body=body,
        )
    except auth_email.HookSignatureError as exc:
        _log.warning("hooks.send_email.rejected", reason=str(exc))
        return _error(401, "invalid signature")

    try:
        payload = json.loads(body)
        email = auth_email.build_email(payload, settings)
    except (ValueError, TypeError, AttributeError) as exc:
        _log.warning("hooks.send_email.bad_payload", reason=str(exc))
        return _error(400, "unsupported email request")

    action = (payload.get("email_data") or {}).get("email_action_type")
    try:
        provider = await auth_email.send(email, settings)
    except auth_email.EmailSendError as exc:
        # The address is deliberately not logged: it is personal data, and the
        # Supabase log already ties this request to its user.
        _log.error("hooks.send_email.failed", action=action, reason=str(exc))
        return _error(502, "The email could not be sent. Try again in a minute.")
    _log.info("hooks.send_email.sent", action=action, provider=provider)
    return JSONResponse(content={})
