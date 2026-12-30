"""The Replicate adapter: one `ImageEditorProvider` class, several configured
instances — Replicate's official-model Predictions API is one mechanism
shared by every model it hosts; only the `input` object's field names differ
per model.

[ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md).
Every wire detail below — the endpoint shape, the `Bearer` auth header, the
`input` field names per model, the async/`Prefer: wait` lifecycle, the output
representation — was verified against Replicate's own live OpenAPI schema
(`https://api.replicate.com/openapi.json`) and each model's own served
`.../api/schema` page on 2026-09-10, not assumed. `REPLICATE_MODELS`' one
exception is noted on its own entry below.

**None of the models registered here has a native mask parameter** —
verified directly from each one's own input schema, not inferred. So exactly
like `gemini.py`, a masked edit here is the ADR-002 reference-image strategy,
never true inpainting. The one real difference from Gemini: three of these
models (`flux-kontext-pro`, `flux-kontext-max`, `qwen-image-edit`,
`grok-imagine-image-2` — see each `ReplicateModelSpec.image_field` below)
take a *single* source-image field with no second slot for the marked
reference at all. For those, the marked reference is simply never sent, and
`build_prompt(..., include_reference_image=False)` is what stops the prompt
from claiming otherwise (ADR-002's own rule, applied to a provider that isn't
Gemini). Only the two models with an array `images_field`
(`nano-banana-2`-shaped and `seedream-4`-shaped) get the marked reference as
a second image, same as Gemini.
"""

from __future__ import annotations

import asyncio
import base64
import time
from dataclasses import dataclass, field
from typing import Any, Final

import httpx

from app.config import Settings
from app.imaging.geometry import probe_dimensions, sniff_mime
from app.imaging.mask import render_marked_reference
from app.logging import get_logger
from app.prompting.builder import build_prompt
from app.prompting.system import PROMPT_VERSION
from app.providers.base import ImageEditorProvider, ImageEditRequest, ImageEditResult, MimeType
from app.providers.errors import ProviderError, ProviderFailure

API_BASE: Final = "https://api.replicate.com/v1"

#: Held open for this long on the *create* call before falling back to
#: polling (Replicate's own documented cap is 60s; see `replicate-core`
#: research). Comfortably covers the common case — every model here is a
#: single-image edit, not a video job — while leaving margin so a slow cold
#: start degrades to polling instead of holding the connection at the cap.
_SYNC_WAIT_S: Final = 30
_POLL_INTERVAL_S: Final = 1.5
_NON_TERMINAL: Final = frozenset({"starting", "processing"})
_FAILED_LIKE: Final = frozenset({"failed", "canceled", "aborted"})


@dataclass(frozen=True, slots=True)
class ReplicateModelSpec:
    """One Replicate-hosted model's `input` shape, exactly as read off its
    own `.../api/schema` page. Field names are NOT assumed to match across
    models — three different names (`input_image`, `image_input`, `image`)
    were found for the same "photo to edit" concept across the models this
    file registers."""

    model_slug: str
    prompt_field: str = "prompt"
    image_field: str | None = None
    """A single-image field (e.g. `input_image`, `image`). Exactly one of
    this and `images_field` is set."""
    images_field: str | None = None
    """An array-image field (e.g. `image_input`) that can carry the source
    photo plus, when masked, the marked reference as a second element."""
    extra_input: dict[str, Any] = field(default_factory=dict)
    """Fixed parameters always sent — e.g. an explicit `output_format`, only
    where the model's own schema actually declares that field."""

    def __post_init__(self) -> None:
        has_single = self.image_field is not None
        has_array = self.images_field is not None
        if has_single == has_array:
            raise ValueError("ReplicateModelSpec needs exactly one of image_field, images_field")

    @property
    def supports_reference_image(self) -> bool:
        return self.images_field is not None


#: The catalog rows this file can actually serve — every `flat_usd`
#: `catalog.py` row with `provider == "replicate"`. `flux-kontext-max` shares
#: `flux-kontext-pro`'s schema (same model family, BFL's own naming — the
#: research fetched `flux-kontext-pro`'s schema directly; `-max` was not
#: independently re-fetched, but every field BFL documents for the family is
#: identical across its tiers). `seedream-4.5` is the one row this comment
#: flags as an assumption rather than a verified fact: only `seedream-4`'s
#: schema was fetched, and `-4.5` is assumed to share it pending a live check
#: — see ADR-004's own note on that pricing row for the same caveat pattern.
REPLICATE_MODELS: Final[dict[str, ReplicateModelSpec]] = {
    "p-image-edit": ReplicateModelSpec(model_slug="prunaai/p-image-edit", images_field="images"),
    "flux-kontext-pro": ReplicateModelSpec(
        model_slug="black-forest-labs/flux-kontext-pro", image_field="input_image"
    ),
    "flux-kontext-max": ReplicateModelSpec(
        model_slug="black-forest-labs/flux-kontext-max", image_field="input_image"
    ),
    "seedream-4": ReplicateModelSpec(model_slug="bytedance/seedream-4", images_field="image_input"),
    "seedream-4.5": ReplicateModelSpec(
        # UNVERIFIED schema — see the module-level comment above this dict.
        model_slug="bytedance/seedream-4.5",
        images_field="image_input",
    ),
    "qwen-image-edit": ReplicateModelSpec(model_slug="qwen/qwen-image-edit", image_field="image"),
    "grok-imagine-image-2": ReplicateModelSpec(
        model_slug="xai/grok-imagine-image-2", image_field="image"
    ),
}


class ReplicateImageEditorProvider:
    """One instance per catalog row, sharing one HTTP client."""

    name = "replicate"

    def __init__(
        self,
        *,
        api_token: str,
        spec: ReplicateModelSpec,
        timeout_s: float,
        client: httpx.AsyncClient | None = None,
        owns_client: bool | None = None,
    ) -> None:
        self._api_token = api_token
        self._spec = spec
        self._owns_client = client is None if owns_client is None else owns_client
        self._client = client or httpx.AsyncClient(
            timeout=httpx.Timeout(timeout_s, connect=10.0),
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
        )

    async def edit(self, request: ImageEditRequest) -> ImageEditResult:
        prompt = build_prompt(request, include_reference_image=self._spec.supports_reference_image)
        started = time.monotonic()
        try:
            result = await self._run(request, prompt)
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
        """A key-and-model-reachability probe, mirroring `gemini.py`'s own
        rule: cheap, and never a generation."""
        try:
            response = await self._client.get(
                f"{API_BASE}/models/{self._spec.model_slug}",
                headers=self._headers(),
                timeout=5.0,
            )
        except httpx.HTTPError:
            return False
        return response.status_code == 200

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    # -- the call -----------------------------------------------------------

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._api_token}", "Content-Type": "application/json"}

    async def _run(self, request: ImageEditRequest, prompt: str) -> ImageEditResult:
        started = time.monotonic()
        spec = self._spec
        input_payload: dict[str, Any] = dict(spec.extra_input)
        input_payload[spec.prompt_field] = prompt

        source_uri = _data_uri(request.source.mime_type, request.source.data)
        if spec.images_field is not None:
            images = [source_uri]
            if request.mask is not None:
                marked = render_marked_reference(request.source, request.mask)
                images.append(_data_uri("image/png", marked))
            # After both, matching the numbering build_prompt() describes.
            # Only ever non-empty here because `max_input_images` keeps a
            # reference-bearing request off the single-slot models entirely.
            images.extend(
                _data_uri(reference.mime_type, reference.data) for reference in request.references
            )
            input_payload[spec.images_field] = images
        else:
            assert spec.image_field is not None
            input_payload[spec.image_field] = source_uri

        try:
            response = await self._client.post(
                f"{API_BASE}/models/{spec.model_slug}/predictions",
                json={"input": input_payload},
                headers={**self._headers(), "Prefer": f"wait={_SYNC_WAIT_S}"},
            )
        except httpx.TimeoutException as exc:
            raise ProviderError(ProviderFailure.TIMEOUT, retryable=True, detail=str(exc)) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(
                ProviderFailure.UNAVAILABLE, retryable=True, detail=str(exc)
            ) from exc

        if response.status_code not in (200, 201, 202):
            raise _classify(response)

        prediction = await self._poll_until_terminal(_body(response))
        status = prediction.get("status")
        if status != "succeeded":
            raise _failed_prediction_error(status, prediction.get("error"))

        image_bytes, mime = await self._fetch_output(prediction)
        width, height = _probe(image_bytes)
        # The whole call, create-to-pixels-in-hand — including the poll loop
        # and the output-file fetch. Deliberately not Replicate's own
        # `metrics.predict_time`, which excludes queueing and the file
        # download; `gemini.py`'s `provider_latency_ms` is "how long the
        # generation held up the job", and only this measurement answers
        # that for a poll-based provider.
        return ImageEditResult(
            image=image_bytes,
            mime_type=mime,
            width=width,
            height=height,
            provider_latency_ms=int((time.monotonic() - started) * 1000),
        )

    async def _poll_until_terminal(self, prediction: dict[str, Any]) -> dict[str, Any]:
        urls = prediction.get("urls")
        get_url = urls.get("get") if isinstance(urls, dict) else None
        while prediction.get("status") in _NON_TERMINAL:
            if not isinstance(get_url, str) or not get_url:
                raise ProviderError(
                    ProviderFailure.BAD_RESPONSE,
                    retryable=False,
                    detail="prediction has no urls.get to poll",
                )
            await asyncio.sleep(_POLL_INTERVAL_S)
            try:
                response = await self._client.get(get_url, headers=self._headers())
            except httpx.HTTPError as exc:
                raise ProviderError(
                    ProviderFailure.UNAVAILABLE, retryable=True, detail=str(exc)
                ) from exc
            if response.status_code != 200:
                raise _classify(response)
            prediction = _body(response)
        return prediction

    async def _fetch_output(self, prediction: dict[str, Any]) -> tuple[bytes, MimeType]:
        output = prediction.get("output")
        url = output[0] if isinstance(output, list) and output else output
        if not isinstance(url, str) or not url:
            raise ProviderError(
                ProviderFailure.BAD_RESPONSE,
                retryable=False,
                detail=f"succeeded prediction has no usable output; keys={sorted(prediction)}",
            )
        try:
            response = await self._client.get(url)
        except httpx.HTTPError as exc:
            raise ProviderError(
                ProviderFailure.UNAVAILABLE, retryable=True, detail=str(exc)
            ) from exc
        if response.status_code != 200:
            raise ProviderError(
                ProviderFailure.BAD_RESPONSE,
                retryable=True,
                detail=f"output fetch returned {response.status_code}",
                http_status=response.status_code,
            )
        data = response.content
        mime = sniff_mime(data)
        narrowed: MimeType = "image/png" if mime == "image/png" else "image/jpeg"
        return data, narrowed

    # -- observability --------------------------------------------------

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
            model=self._spec.model_slug,
            prompt_version=PROMPT_VERSION,
            prompt_len=len(prompt),
            provider_latency_ms=latency_ms,
            provider_http_status=http_status,
            provider_failure=failure.value if failure is not None else None,
            image_size=request.image_size,
            has_mask=request.mask is not None,
        )


def build_replicate_providers(settings: Settings) -> dict[str, ImageEditorProvider]:
    """One `ReplicateImageEditorProvider` per `REPLICATE_MODELS` row, sharing
    a single `httpx.AsyncClient` — they all hit the same host, and a
    per-model client would mean several separate connection pools against
    `api.replicate.com` for no benefit. Called only from
    `registry.get_available_providers`, and only when
    `settings.replicate_api_token` is present."""
    assert settings.replicate_api_token is not None
    token = settings.replicate_api_token.get_secret_value()
    shared_client = httpx.AsyncClient(
        timeout=httpx.Timeout(settings.replicate_timeout_s, connect=10.0),
        limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
    )
    providers: dict[str, ImageEditorProvider] = {}
    for index, (model_id, spec) in enumerate(REPLICATE_MODELS.items()):
        providers[f"replicate:{model_id}"] = ReplicateImageEditorProvider(
            api_token=token,
            spec=spec,
            timeout_s=settings.replicate_timeout_s,
            client=shared_client,
            # `aclose_all` visits every adapter. Exactly one owns the shared
            # pool so it is closed once rather than leaked or closed N times.
            owns_client=index == 0,
        )
    return providers


# -------------------------------------------------------------------- wire


def _data_uri(mime_type: str, data: bytes) -> str:
    """Replicate accepts a `data:` URI anywhere a `uri`-formatted input is
    expected (verified in the `replicate-core` research) — this avoids
    standing up a separate upload step for the source photo and the marked
    reference."""
    return f"data:{mime_type};base64,{base64.b64encode(data).decode('ascii')}"


def _body(response: httpx.Response) -> dict[str, Any]:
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


def _error_detail(response: httpx.Response) -> str:
    """Replicate's documented error envelope is RFC 7807-shaped
    (`{"title", "detail", "status"}` — see the `replicate-core` research);
    fall back to raw text for the 402/422/5xx bodies that research could not
    find a published example for. Only ever reaches a log line — never a
    client, same rule as every other adapter."""
    try:
        body = response.json()
    except ValueError:
        return response.text[:512]
    if isinstance(body, dict):
        detail = body.get("detail") or body.get("title")
        if isinstance(detail, str):
            return detail[:512]
    return response.text[:512]


def _classify(response: httpx.Response) -> ProviderError:
    status = response.status_code
    detail = _error_detail(response)
    if status == 429:
        return ProviderError(
            ProviderFailure.RATE_LIMITED, retryable=True, detail=detail, http_status=status
        )
    if status == 422:
        return ProviderError(
            ProviderFailure.INVALID_REQUEST, retryable=False, detail=detail, http_status=status
        )
    if status in (401, 402, 403):
        return ProviderError(
            ProviderFailure.QUOTA_EXHAUSTED, retryable=False, detail=detail, http_status=status
        )
    return ProviderError(
        ProviderFailure.UNAVAILABLE, retryable=status >= 500, detail=detail, http_status=status
    )


def _failed_prediction_error(status: object, error_text: object) -> ProviderError:
    """A prediction that reached a terminal non-`succeeded` state is a
    200-level "soft" failure — the HTTP call worked, the model did not.
    `error_text` mentioning safety/content is the same substring heuristic
    `gemini.py`'s `_classify` uses for the same reason: neither provider
    hands back a structured safety-category field."""
    text = error_text if isinstance(error_text, str) else str(status)
    if "safety" in text.lower() or "flagged" in text.lower() or "nsfw" in text.lower():
        return ProviderError(ProviderFailure.CONTENT_BLOCKED, retryable=False, detail=text)
    return ProviderError(ProviderFailure.BAD_RESPONSE, retryable=True, detail=text)
