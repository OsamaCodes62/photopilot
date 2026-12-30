"""Structured logging, the request-id middleware, and the redaction that keeps
user content out of the log.

plan/06-milestone-2-backend.md §9. The banned-field processor is deliberate:
§9.2 forbids image bytes, prompt text, the API key and the device JWT at every
level, and a rule that is only written down gets broken. Here it is enforced by
a processor that drops the key regardless of who logged it.
"""

from __future__ import annotations

import hashlib
import logging
import time
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any

import structlog
from fastapi import FastAPI, Request, Response

from app.config import Settings
from app.ids import new_id

#: Never serialised, at any level, by anybody. §9.2.
_BANNED_KEYS = frozenset(
    {
        "image",
        "image_bytes",
        "data",
        "source_data",
        "mask_png",
        "prompt",
        "user_intent",
        "api_key",
        "gemini_api_key",
        "token",
        "authorization",
        "attestation",
        "jwt",
        "secret",
    }
)


def prompt_fingerprint(prompt: str) -> str:
    """`prompt_sha256[:12]` — enough to correlate a repeat of the same prompt
    without storing what somebody wrote about their own photograph (§9.2)."""
    return hashlib.sha256(prompt.encode("utf-8")).hexdigest()[:12]


def _drop_banned(
    _logger: object, _name: str, event_dict: MutableMapping[str, Any]
) -> MutableMapping[str, Any]:
    for key in list(event_dict):
        if key.lower() in _BANNED_KEYS:
            event_dict[key] = "<redacted>"
    return event_dict


def configure_logging(settings: Settings) -> None:
    renderer: structlog.typing.Processor = (
        structlog.processors.JSONRenderer()
        if settings.is_production_like or settings.env == "ci"
        else structlog.dev.ConsoleRenderer(colors=True)
    )
    structlog.configure(
        processors=[
            structlog.contextvars.merge_contextvars,
            structlog.processors.add_log_level,
            structlog.processors.TimeStamper(fmt="iso", utc=True),
            _drop_banned,
            structlog.processors.StackInfoRenderer(),
            renderer,
        ],
        wrapper_class=structlog.make_filtering_bound_logger(logging.INFO),
        cache_logger_on_first_use=True,
    )


def get_logger(name: str = "photopilot") -> structlog.stdlib.BoundLogger:
    logger: structlog.stdlib.BoundLogger = structlog.get_logger(name)
    return logger


def install_request_logging(app: FastAPI) -> None:
    """One structured line per request, and `X-Request-Id` on every response —
    including error responses, where it is the only identifier a user could be
    asked to quote (§6.4)."""

    @app.middleware("http")
    async def _log_requests(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request_id = request.headers.get("X-Request-Id") or new_id()
        request.state.request_id = request_id
        structlog.contextvars.bind_contextvars(request_id=request_id)
        started = time.monotonic()
        try:
            response = await call_next(request)
        except Exception:
            # The exception handler renders the body; this only records that
            # the request died before one could be produced.
            get_logger().exception(
                "request.failed",
                route=_route_template(request),
                duration_ms=int((time.monotonic() - started) * 1000),
            )
            raise
        finally:
            structlog.contextvars.unbind_contextvars("request_id")

        response.headers["X-Request-Id"] = request_id
        if request.url.path not in ("/health", "/health/ready"):
            get_logger().info(
                "request",
                request_id=request_id,
                route=_route_template(request),
                http_status=response.status_code,
                duration_ms=int((time.monotonic() - started) * 1000),
                device_id=getattr(request.state, "device_id", None),
            )
        return response


def _route_template(request: Request) -> str:
    """The templated path (`POST /v1/projects/{pid}/edits`), never the
    interpolated one — an interpolated path puts project ids in the log and
    makes every route cardinality-1 in a dashboard (§9.1)."""
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    return f"{request.method} {path or request.url.path}"
