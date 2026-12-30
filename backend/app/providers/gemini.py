"""The Gemini adapter: PhotoPilot's vocabulary translated into one documented
JSON body, and nothing else.

plan/06-milestone-2-backend.md §4. httpx rather than `google-genai` because the
request body is a stable documented shape (§4.1) — a small adapter against it
pins cleanly, is driven exactly by `respx`, and does not move under us when the
SDK ships a breaking minor.

**On the mask, read [ADR-002](../../plan/decisions/ADR-002-brush-mask-provider-strategy.md).**
The Interactions API has no mask input. The documented body is exactly
`{model, input[], response_format, tools, generation_config,
previous_interaction_id, background, store}` — there is no `mask`, no
`edit_mask`, no `inpaint`. What this file does with a brush selection is a
**model-behaviour strategy**: it sends the clean photograph plus a second
reference image with the selected area marked, and frames the constraint in
words. That is not mask-aware inpainting and must never be described as it.
A future `MaskInpaintingProvider` consumes `MaskSpec.rendered` natively, with
no client change — which is the whole point of the abstraction.

Nothing this module produces reaches a client. The model id, the endpoint, the
provider name and the failure detail exist for `Settings`, for the request body
and for the log line; §9.3 keeps them off the wire structurally, because
`ImageEditResult` has `extra="forbid"` and no field for any of them.
"""

from __future__ import annotations

import base64
import time
from typing import Any, Final

import httpx

from app.imaging.geometry import probe_dimensions
from app.imaging.mask import render_marked_reference
from app.logging import get_logger
from app.prompting.builder import build_prompt
from app.prompting.system import PROMPT_VERSION
from app.providers.base import (
    ImageEditRequest,
    ImageEditResult,
    MimeType,
)
from app.providers.errors import ProviderError, ProviderFailure

#: The API version lives here once. §13's open questions record that the
#: Interactions API is announced GA while every documented endpoint is still
#: `/v1beta/`; when that settles, this line is the whole change.
API_BASE: Final = "https://generativelanguage.googleapis.com/v1beta"

ENDPOINT: Final = f"{API_BASE}/interactions"
HEALTH_ENDPOINT: Final = f"{API_BASE}/models"

_MIME_TYPES: Final = frozenset({"image/jpeg", "image/png"})

#: Above this the returned aspect has drifted far enough from what was asked
#: for that `app.imaging.geometry` will be doing real work to normalise it.
#: Worth a log field; not worth a failure — see `_check_geometry`.
_ASPECT_DRIFT_TOLERANCE: Final = 0.02


def thinking_level_for(model: str, latency_class: str) -> str:
    """The cheapest thinking level the model accepts on the interactive path.

    §13's commercial note: the lowest level on the interactive path is a margin
    decision as much as a latency one; batch work is not waiting on a phone, so
    it can afford to think (`high`). `minimal` only exists on the Flash models
    — the Pro image model rejects it outright ("Allowed values are: low,
    high"), which failed every interactive edit routed to Pro — so Pro drops to
    its own lowest level, `low`.
    """
    if latency_class != "interactive":
        return "high"
    return "low" if "-pro" in model else "minimal"


class GeminiImageEditorProvider:
    """One `edit()` per generation. No retry loop and no backoff here: the job
    runner owns retry policy because it also owns the credit that would be
    debited twice."""

    name = "gemini"

    def __init__(
        self,
        *,
        api_key: str,
        model: str,
        timeout_s: float,
        store: bool,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self._api_key = api_key
        self._model = model
        self._store = store
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=10.0),
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
        )

    async def edit(self, request: ImageEditRequest) -> ImageEditResult:
        prompt = build_prompt(request)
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
            request,
            prompt,
            latency_ms=result.provider_latency_ms,
            http_status=200,
            failure=None,
        )
        return result

    async def health(self) -> bool:
        """A key-and-reachability probe for `GET /health/ready`. Deliberately
        not a generation: a readiness check that costs money and four seconds
        is a check nobody leaves enabled."""
        try:
            response = await self._client.get(
                HEALTH_ENDPOINT,
                headers={"x-goog-api-key": self._api_key},
                timeout=5.0,
            )
        except httpx.HTTPError:
            return False
        return response.status_code == 200

    async def aclose(self) -> None:
        """Closes only a client this provider created. An injected client
        belongs to whoever injected it — `respx` reuses one across a test
        module, and closing somebody else's transport turns a teardown into a
        failure three tests later."""
        if self._owns_client:
            await self._client.aclose()

    # -- the call ---------------------------------------------------------

    async def _post(self, request: ImageEditRequest, prompt: str) -> ImageEditResult:
        blocks: list[dict[str, Any]] = [
            {"type": "text", "text": prompt},
            {
                "type": "image",
                "mime_type": request.source.mime_type,
                "data": base64.b64encode(request.source.data).decode("ascii"),
            },
        ]

        if request.mask is not None:
            # ADR-002: the second image is a *reference photograph with the
            # selected area marked*, not a mask channel. The model is being
            # shown where to look, not told which pixels it may write.
            marked_png = render_marked_reference(request.source, request.mask)
            blocks.append(
                {
                    "type": "image",
                    "mime_type": "image/png",
                    "data": base64.b64encode(marked_png).decode("ascii"),
                }
            )

        # After the source and after the marked mask reference, so the
        # numbering build_prompt() describes is the numbering on the wire.
        for reference in request.references:
            blocks.append(
                {
                    "type": "image",
                    "mime_type": reference.mime_type,
                    "data": base64.b64encode(reference.data).decode("ascii"),
                }
            )

        payload: dict[str, Any] = {
            "model": self._model,
            "input": blocks,
            "response_format": {
                "type": "image",
                "mime_type": "image/jpeg",
                "aspect_ratio": request.aspect_ratio,
                "image_size": request.image_size,
            },
            "generation_config": {
                "thinking_level": thinking_level_for(self._model, request.latency_class)
            },
            # §4.4 / §13 decision 3 — false, so the user's photograph is not
            # retained by a third party for 55 days.
            "store": self._store,
        }

        started = time.monotonic()
        try:
            response = await self._client.post(
                ENDPOINT,
                json=payload,
                headers={
                    "x-goog-api-key": self._api_key,
                    "content-type": "application/json",
                },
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

        image_bytes, mime = _extract_image(_response_body(response))
        width, height = _probe(image_bytes)
        self._check_geometry(request, width, height)

        return ImageEditResult(
            image=image_bytes,
            mime_type=mime,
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
        """One line per provider call, success or failure, with the §9.1 fields
        this layer owns. `prompt_len` and never the prompt: people describe
        their own photographs, their families and their bodies in it (§9.2)."""
        get_logger().info(
            "provider.call",
            request_id=request.request_id,
            provider=self.name,
            model=self._model,
            prompt_version=PROMPT_VERSION,
            prompt_len=len(prompt),
            provider_latency_ms=latency_ms,
            provider_http_status=http_status,
            provider_failure=failure.value if failure is not None else None,
            image_size=request.image_size,
            has_mask=request.mask is not None,
            stroke_count=len(request.mask.strokes) if request.mask is not None else 0,
        )

    def _check_geometry(self, request: ImageEditRequest, width: int, height: int) -> None:
        """§4.3 asks for a loud failure on mismatched output geometry, and
        §4.3 also records a real report of a 2048x1024 input returning
        1472x704. Both cannot be honoured: a hard raise here would fail live
        traffic for a documented model behaviour, and would fail it *after* the
        image has been paid for.

        So the loud signal is a log field and the correction stays where §4.3
        put it — `app.imaging.geometry` normalises every stored version back to
        the project's source aspect, which is what actually keeps the
        before/after divider honest. A raise belongs here only once the exact
        `(image_size, aspect_ratio)` pixel table has been measured; until then
        `aspect_drift` is the number that tells you whether it is worth it.
        """
        want = _aspect_of(request.aspect_ratio)
        got = width / height
        drift = abs(got - want) / want
        if drift > _ASPECT_DRIFT_TOLERANCE:
            get_logger().info(
                "provider.aspect_drift",
                request_id=request.request_id,
                provider=self.name,
                model=self._model,
                image_size=request.image_size,
                requested_aspect=request.aspect_ratio,
                returned_width=width,
                returned_height=height,
                aspect_drift=round(drift, 4),
            )


def _aspect_of(ratio: str) -> float:
    w, _, h = ratio.partition(":")
    return float(w) / float(h)


def _probe(image_bytes: bytes) -> tuple[int, int]:
    """A response that decodes to nothing is a 200 with no usable image in it,
    which is exactly what `BAD_RESPONSE` names."""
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


def _classify(response: httpx.Response) -> ProviderError:
    """`detail` carries provider text for the log line and for nothing else —
    the exception handler that maps `ProviderError` onto an `ApiError` discards
    it (§9.3), which is what structurally keeps Google's prose off a phone."""
    status = response.status_code
    body = response.text[:512]
    if status == 429:
        return ProviderError(
            ProviderFailure.RATE_LIMITED,
            retryable=True,
            detail=body,
            http_status=status,
        )
    if status in (400, 422) and "safety" in body.lower():
        return ProviderError(
            ProviderFailure.CONTENT_BLOCKED,
            retryable=False,
            detail=body,
            http_status=status,
        )
    if status in (400, 422):
        return ProviderError(
            ProviderFailure.INVALID_REQUEST,
            retryable=False,
            detail=body,
            http_status=status,
        )
    if status in (402, 403):
        return ProviderError(
            ProviderFailure.QUOTA_EXHAUSTED,
            retryable=False,
            detail=body,
            http_status=status,
        )
    return ProviderError(
        ProviderFailure.UNAVAILABLE,
        retryable=status >= 500,
        detail=body,
        http_status=status,
    )


def _extract_image(body: dict[str, Any]) -> tuple[bytes, MimeType]:
    """§13's open question — "is the `steps[]` image fallback in
    `_extract_image` real?" — is settled. Verified 2026-09-17 against a real
    `gemini-3.1-flash-image` response (recorded, redacted, at
    `tests/fixtures/gemini/model_output_response.json`): the body has no
    `interaction` wrapper and no `output_image` at any depth. The image is a
    content block inside a `model_output` step:

        {"steps": [{"type": "thought", ...},
                    {"type": "model_output",
                     "content": [{"type": "image", "mime_type": "...", "data": "..."}]}]}

    The old fallback guessed `step["output_image"]` directly, which never
    matched anything real and would have silently failed every generation had
    the documented location also been absent — which, for this model, it
    always is. That guess is gone; the walk below is the confirmed shape. The
    `interaction.output_image.data` location from Google's docs is kept as a
    first check in case a different model or API revision ever produces it,
    but nothing has been observed to take that path.
    """
    interaction = body.get("interaction")
    if not isinstance(interaction, dict):
        interaction = body

    out = interaction.get("output_image")
    if isinstance(out, dict) and out.get("data"):
        return _decode(out)

    steps = interaction.get("steps")
    if isinstance(steps, list):
        for step in steps:
            if not isinstance(step, dict) or step.get("type") != "model_output":
                continue
            content = step.get("content")
            if not isinstance(content, list):
                continue
            for block in content:
                if isinstance(block, dict) and block.get("type") == "image" and block.get("data"):
                    return _decode(block)

    raise ProviderError(
        ProviderFailure.BAD_RESPONSE,
        retryable=False,
        detail=f"no image in response; keys={sorted(interaction)}",
    )


def _decode(block: dict[str, Any]) -> tuple[bytes, MimeType]:
    """`ImageEditResult.mime_type` is a two-value `Literal`, so an unexpected
    third value has to fail here rather than be coerced into one of the two —
    a PNG stored as `image/jpeg` breaks the derivative pipeline silently."""
    raw = block.get("data")
    if not isinstance(raw, str) or not raw:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="output_image.data is not a non-empty string",
        )
    try:
        data = base64.b64decode(raw, validate=True)
    except (ValueError, TypeError) as exc:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="output_image.data is not valid base64",
        ) from exc

    mime = block.get("mime_type", "image/jpeg")
    if mime not in _MIME_TYPES:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"unsupported output mime_type: {mime!r}",
        )
    narrowed: MimeType = "image/png" if mime == "image/png" else "image/jpeg"
    return data, narrowed
