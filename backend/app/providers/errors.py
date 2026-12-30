"""Typed provider failures.

plan/06-milestone-2-backend.md §3.2. `detail` and `http_status` exist for the
log line and for nothing else — the exception handler that maps a
`ProviderError` onto an `ApiError` discards both, which is what structurally
prevents provider text from reaching a user (§9.3).
"""

from __future__ import annotations

import enum


class ProviderFailure(enum.StrEnum):
    TIMEOUT = "timeout"
    RATE_LIMITED = "rate_limited"
    QUOTA_EXHAUSTED = "quota_exhausted"
    CONTENT_BLOCKED = "content_blocked"
    INVALID_REQUEST = "invalid_request"
    BAD_RESPONSE = "bad_response"
    """A 200 with no usable image in it."""
    UNAVAILABLE = "unavailable"


class ProviderError(Exception):
    def __init__(
        self,
        kind: ProviderFailure,
        *,
        retryable: bool,
        detail: str = "",
        http_status: int | None = None,
    ) -> None:
        super().__init__(f"{kind}: {detail}")
        self.kind = kind
        self.retryable = retryable
        self.detail = detail
        self.http_status = http_status
