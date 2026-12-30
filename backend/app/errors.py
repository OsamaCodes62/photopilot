"""One error shape for every non-2xx response, and the fixed table of
user-visible strings.

plan/06-milestone-2-backend.md §6.4 and §9.3. `message` is chosen by the server
from the table below — never provider text, never an exception string, never an
identifier. `category` is a client-side copy selector, not something displayed.
`request_id` is the only internal identifier that crosses the boundary, and it
is deliberately opaque.
"""

from __future__ import annotations

import enum
from typing import Literal

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.logging import get_logger

_log = get_logger(__name__)

CreditDisposition = Literal["not_consumed", "refunded"]
"""§13 decision 5: design §15 requires a string for the consumed-on-failure case
and never writes it. Until that copy is approved, no failure path may return
`consumed` — so the type does not contain it."""


class ErrorCategory(enum.StrEnum):
    INVALID_REQUEST = "invalid_request"
    UNAUTHORIZED = "unauthorized"
    NO_CREDITS = "no_credits"
    RATE_LIMITED = "rate_limited"
    CONTENT_BLOCKED = "content_blocked"
    PROVIDER_TIMEOUT = "provider_timeout"
    PROVIDER_UNAVAILABLE = "provider_unavailable"
    INTERNAL = "internal"


#: The canonical status per category (§6.4). A call site may override it where
#: HTTP semantics demand a different code for the same copy — 404 for a stale
#: project id, 413 for an oversized upload — but it may never invent a new
#: user-visible string.
STATUS: dict[ErrorCategory, int] = {
    ErrorCategory.INVALID_REQUEST: 400,
    ErrorCategory.UNAUTHORIZED: 401,
    ErrorCategory.NO_CREDITS: 402,
    ErrorCategory.CONTENT_BLOCKED: 422,
    ErrorCategory.RATE_LIMITED: 429,
    ErrorCategory.INTERNAL: 500,
    ErrorCategory.PROVIDER_UNAVAILABLE: 503,
    ErrorCategory.PROVIDER_TIMEOUT: 504,
}

#: Design §15, verbatim. Two categories deliberately have no screen: the client
#: re-attests on `unauthorized` and routes to the paywall on `no_credits`, so
#: the string is never rendered — it exists so the shape is uniform.
MESSAGE: dict[ErrorCategory, str] = {
    ErrorCategory.INVALID_REQUEST: "We couldn't complete that request.",
    ErrorCategory.UNAUTHORIZED: "Your session expired. Please try again.",
    ErrorCategory.NO_CREDITS: "You're out of credits.",
    ErrorCategory.CONTENT_BLOCKED: "We can't edit that photo.",
    ErrorCategory.RATE_LIMITED: "Too many requests. Please wait a moment and try again.",
    ErrorCategory.INTERNAL: "Something went wrong. Please try again.",
    ErrorCategory.PROVIDER_UNAVAILABLE: "Editing is unavailable right now. Please try again soon.",
    ErrorCategory.PROVIDER_TIMEOUT: "This is taking too long. Please try again.",
}

RETRYABLE: dict[ErrorCategory, bool] = {
    ErrorCategory.INVALID_REQUEST: False,
    ErrorCategory.UNAUTHORIZED: True,
    ErrorCategory.NO_CREDITS: False,
    ErrorCategory.CONTENT_BLOCKED: False,
    ErrorCategory.RATE_LIMITED: True,
    ErrorCategory.INTERNAL: True,
    ErrorCategory.PROVIDER_UNAVAILABLE: True,
    ErrorCategory.PROVIDER_TIMEOUT: True,
}


class ApiErrorBody(BaseModel):
    """The client-visible half. Fields are listed explicitly and the model
    forbids extras, so no `**row` spread can ever widen it (§9.3)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    category: ErrorCategory
    message: str
    request_id: str
    retryable: bool
    credit: CreditDisposition


class ApiError(Exception):
    """Raise this, never `HTTPException`, for anything a client will read.

    `detail` is for the log line and for nothing else. The exception handler
    discards it — that is the structural guarantee that provider text cannot
    reach a user (§9.3).
    """

    def __init__(
        self,
        category: ErrorCategory,
        *,
        credit: CreditDisposition = "not_consumed",
        status_code: int | None = None,
        detail: str = "",
        retryable: bool | None = None,
    ) -> None:
        super().__init__(f"{category}: {detail}" if detail else str(category))
        self.category = category
        self.credit = credit
        self.status_code = status_code if status_code is not None else STATUS[category]
        self.detail = detail
        self.retryable = RETRYABLE[category] if retryable is None else retryable

    def body(self, request_id: str) -> ApiErrorBody:
        return ApiErrorBody(
            category=self.category,
            message=MESSAGE[self.category],
            request_id=request_id,
            retryable=self.retryable,
            credit=self.credit,
        )


def _request_id(request: Request) -> str:
    value = getattr(request.state, "request_id", None)
    return value if isinstance(value, str) else "unknown"


def _render(request: Request, error: ApiError) -> JSONResponse:
    request_id = _request_id(request)
    return JSONResponse(
        status_code=error.status_code,
        content={"error": error.body(request_id).model_dump(mode="json")},
        headers={"X-Request-Id": request_id},
    )


def install_exception_handlers(app: FastAPI) -> None:
    """Every escape route out of a router funnels through one of these, so
    there is no path by which a stack trace or a provider string is serialised.
    """

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, ApiError)
        # `detail` is written for the log and never reaches the response body
        # (§9.3), but it only helps if something actually logs it. Without this
        # a rejected attestation shows up as a bare 401 with no reason.
        if exc.detail:
            _log.warning(
                "api_error",
                category=str(exc.category),
                status=exc.status_code,
                detail=exc.detail,
                route=f"{request.method} {request.url.path}",
                request_id=_request_id(request),
            )
        return _render(request, exc)

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: Exception) -> JSONResponse:
        # Pydantic's report names fields and echoes submitted values. It is
        # useful in a log and unacceptable in a response body.
        return _render(request, ApiError(ErrorCategory.INVALID_REQUEST, detail=str(exc)[:512]))

    @app.exception_handler(StarletteHTTPException)
    async def _http(request: Request, exc: Exception) -> JSONResponse:
        assert isinstance(exc, StarletteHTTPException)
        category = (
            ErrorCategory.UNAUTHORIZED
            if exc.status_code in (401, 403)
            else ErrorCategory.INVALID_REQUEST
            if exc.status_code < 500
            else ErrorCategory.INTERNAL
        )
        return _render(
            request,
            ApiError(category, status_code=exc.status_code, detail=str(exc.detail)[:512]),
        )

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
        return _render(
            request,
            ApiError(ErrorCategory.INTERNAL, detail=f"{type(exc).__name__}: {exc}"[:512]),
        )
