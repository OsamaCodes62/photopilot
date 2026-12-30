"""The OpenAI adapter: `POST /v1/images/edits`, the one provider in this
router with a genuine native mask parameter.

[ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md).
Every wire detail below — the multipart request shape, the field names, the
`quality` enum, the always-base64 response, the error envelope — was read
directly from OpenAI's own published OpenAPI specification and cross-checked
against its rendered API reference on 2026-09-10 (see the ADR's schema
research for both sources).

**On the mask — the opposite situation from every other adapter in this
package.** OpenAI's docs state the `mask` parameter's transparent pixels mark
the region to edit: a real pixel-level constraint the model enforces, not a
model-behaviour strategy like Gemini's marked-reference photo (ADR-002) or
the plain-text region hint the single-image-slot Replicate models fall back
to. `app.imaging.mask.render_alpha_mask_png` produces exactly the alpha-channel
convention this parameter documents. Never call this a "mask" for Gemini or a
Replicate model that does not have one — and never call Gemini's reference
image a "mask" here either; the terminology in ADR-002's binding table is
provider-specific, not generic.
"""

from __future__ import annotations

import base64
import time
from typing import Any, Final

import httpx

from app.config import Settings
from app.imaging.geometry import probe_dimensions, sniff_mime
from app.imaging.mask import render_alpha_mask_png
from app.logging import get_logger
from app.prompting.builder import build_prompt
from app.prompting.system import PROMPT_VERSION
from app.providers.base import ImageEditorProvider, ImageEditRequest, ImageEditResult, MimeType
from app.providers.errors import ProviderError, ProviderFailure

API_BASE: Final = "https://api.openai.com/v1"
ENDPOINT: Final = f"{API_BASE}/images/edits"
HEALTH_ENDPOINT: Final = f"{API_BASE}/models"

#: gpt-image-1.5 supports low/medium/high/auto (xhigh/max are documented only
#: for the separate gpt-image-2.5 family) — `catalog.py` registers exactly
#: two of these as routable rows, medium and high.
Quality = str


class OpenAIImageEditorProvider:
    """One instance per quality tier — `build_openai_providers` constructs
    both, sharing one `httpx.AsyncClient`. `quality` is fixed per instance
    rather than a per-request argument because `ImageEditorProvider.edit`
    takes only an `ImageEditRequest`; the router picks the instance (and so
    the quality) before `edit` is ever called — see `model_router.choose`."""

    name = "openai"

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        quality: Quality,
        timeout_s: float,
        client: httpx.AsyncClient | None = None,
        owns_client: bool | None = None,
    ) -> None:
        self._api_key = api_key
        self._model = model
        self._quality = quality
        self._owns_client = client is None if owns_client is None else owns_client
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=10.0),
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
        )

    async def edit(self, request: ImageEditRequest) -> ImageEditResult:
        # No second reference image on this path — real or not, this adapter
        # never sends one: with a mask, the alpha channel is the constraint;
        # without one, there is nothing to reference at all.
        prompt = build_prompt(request, include_reference_image=False)
        started = time.monotonic()
        try:
            result = await self._post(request, prompt)
        except ProviderError as exc:
            self._log_call(
                request,
                prompt,
                latency_ms=int((time.monotonic() - started) * 1000),
                http_status=exc.http_status,
                failure=exc.kind,
            )
            raise
        self._log_call(
            request, prompt, latency_ms=result.provider_latency_ms, http_status=200, failure=None
        )
        return result

    async def health(self) -> bool:
        try:
            response = await self._client.get(
                HEALTH_ENDPOINT,
                headers={"Authorization": f"Bearer {self._api_key}"},
                timeout=5.0,
            )
        except httpx.HTTPError:
            return False
        return response.status_code == 200

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    # -- the call -------------------------------------------------------

    async def _post(self, request: ImageEditRequest, prompt: str) -> ImageEditResult:
        source_ext = "png" if request.source.mime_type == "image/png" else "jpg"
        files: dict[str, tuple[str, bytes, str]] = {
            "image": (f"source.{source_ext}", request.source.data, request.source.mime_type),
        }
        if request.mask is not None:
            mask_png = render_alpha_mask_png(
                request.mask, request.source.width, request.source.height
            )
            files["mask"] = ("mask.png", mask_png, "image/png")

        data = {
            "prompt": prompt,
            "model": self._model,
            "quality": self._quality,
            "n": "1",
        }

        started = time.monotonic()
        try:
            response = await self._client.post(
                ENDPOINT,
                data=data,
                files=files,
                headers={"Authorization": f"Bearer {self._api_key}"},
            )
        except httpx.TimeoutException as exc:
            raise ProviderError(ProviderFailure.TIMEOUT, retryable=True, detail=str(exc)) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(
                ProviderFailure.UNAVAILABLE, retryable=True, detail=str(exc)
            ) from exc

        latency_ms = int((time.monotonic() - started) * 1000)

        if response.status_code != 200:
            raise _classify(response)

        image_bytes = _extract_image(_response_body(response))
        width, height = _probe(image_bytes)
        mime = sniff_mime(image_bytes)
        narrowed: MimeType = "image/png" if mime == "image/png" else "image/jpeg"

        return ImageEditResult(
            image=image_bytes,
            mime_type=narrowed,
            width=width,
            height=height,
            provider_latency_ms=latency_ms,
        )

    # -- observability ----------------------------------------------------

    def _log_call(
        self,
        request: ImageEditRequest,
        prompt: str,
        *,
        latency_ms: int,
        http_status: int | None,
        failure: ProviderFailure | None,
    ) -> None:
        get_logger().info(
            "provider.call",
            request_id=request.request_id,
            provider=self.name,
            model=f"{self._model}:{self._quality}",
            prompt_version=PROMPT_VERSION,
            prompt_len=len(prompt),
            provider_latency_ms=latency_ms,
            provider_http_status=http_status,
            provider_failure=failure.value if failure is not None else None,
            image_size=request.image_size,
            has_mask=request.mask is not None,
        )


def build_openai_providers(settings: Settings) -> dict[str, ImageEditorProvider]:
    """`catalog.py`'s two OpenAI rows (`gpt-image-1.5-medium`,
    `gpt-image-1.5-high`), sharing one client. Called only from
    `registry.get_available_providers`, only when `settings.openai_api_key`
    is present."""
    assert settings.openai_api_key is not None
    api_key = settings.openai_api_key.get_secret_value()
    shared_client = httpx.AsyncClient(
        timeout=httpx.Timeout(settings.openai_timeout_s, connect=10.0),
        limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
    )
    return {
        f"openai:gpt-image-1.5-{quality}": OpenAIImageEditorProvider(
            api_key=api_key,
            model="gpt-image-1.5",
            quality=quality,
            timeout_s=settings.openai_timeout_s,
            client=shared_client,
            # `aclose_all` visits every adapter. Exactly one owns the shared
            # pool so it is closed once rather than leaked (see replicate.py's
            # identical `owns_client` guard).
            owns_client=index == 0,
        )
        for index, quality in enumerate(("medium", "high"))
    }


# -------------------------------------------------------------------- wire


def _response_body(response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError as exc:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="200 with a non-JSON body",
            http_status=response.status_code,
        ) from exc
    if not isinstance(body, dict):
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"200 with a {type(body).__name__} body",
            http_status=response.status_code,
        )
    return body


def _extract_image(body: dict[str, Any]) -> bytes:
    """`data[0].b64_json` — gpt-image models return base64 unconditionally
    (verified: `response_format` has no effect on them, per the schema
    research), so there is no `url` branch to handle here."""
    data = body.get("data")
    if not isinstance(data, list) or not data or not isinstance(data[0], dict):
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"no data[0] in response; keys={sorted(body)}",
        )
    raw = data[0].get("b64_json")
    if not isinstance(raw, str) or not raw:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="data[0].b64_json is not a non-empty string",
        )
    try:
        return base64.b64decode(raw, validate=True)
    except (ValueError, TypeError) as exc:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="data[0].b64_json is not valid base64",
        ) from exc


def _probe(image_bytes: bytes) -> tuple[int, int]:
    try:
        width, height = probe_dimensions(image_bytes)
    except Exception as exc:  # Pillow raises a wide family for malformed input
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"undecodable image: {type(exc).__name__}",
        ) from exc
    if width <= 0 or height <= 0:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"degenerate image {width}x{height}",
        )
    return width, height


def _classify(response: httpx.Response) -> ProviderError:
    """OpenAI's envelope is `{"error": {"message","type","param","code"}}`
    (verified in the schema research); `detail` here carries that text for
    the log line only — the exception handler that maps `ProviderError` onto
    an `ApiError` discards it, same as every other adapter (§9.3)."""
    status = response.status_code
    body = response.text[:512]
    error_type = ""
    try:
        parsed = response.json()
        if isinstance(parsed, dict) and isinstance(parsed.get("error"), dict):
            error_type = str(parsed["error"].get("type", ""))
            body = str(parsed["error"].get("message", body))
    except ValueError:
        pass

    if status == 429:
        return ProviderError(
            ProviderFailure.RATE_LIMITED, retryable=True, detail=body, http_status=status
        )
    if status == 503:
        return ProviderError(
            ProviderFailure.UNAVAILABLE, retryable=True, detail=body, http_status=status
        )
    if status == 400 and ("content_policy" in error_type or "safety" in body.lower()):
        return ProviderError(
            ProviderFailure.CONTENT_BLOCKED, retryable=False, detail=body, http_status=status
        )
    if status == 400:
        return ProviderError(
            ProviderFailure.INVALID_REQUEST, retryable=False, detail=body, http_status=status
        )
    if status in (401, 403):
        return ProviderError(
            ProviderFailure.QUOTA_EXHAUSTED, retryable=False, detail=body, http_status=status
        )
    return ProviderError(
        ProviderFailure.UNAVAILABLE, retryable=status >= 500, detail=body, http_status=status
    )
