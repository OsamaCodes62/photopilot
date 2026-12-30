"""The Replicate adapter, driven entirely through `respx` — no real network
call. Covers the two schema shapes `catalog.py` actually routes to: a
single-image field model (`flux-kontext-pro`, output a single URI) and an
array-image field model (`seedream-4`, output a list of URIs), plus the
create/poll lifecycle and error classification shared by both.
"""

from __future__ import annotations

import io
import json

import httpx
import pytest
import respx
from PIL import Image

from app.providers.base import (
    DisplayToSourceTransform,
    ImageEditRequest,
    MaskSpec,
    SourceImage,
    Stroke,
)
from app.providers.errors import ProviderError, ProviderFailure
from app.providers.replicate import (
    API_BASE,
    REPLICATE_MODELS,
    ReplicateImageEditorProvider,
    ReplicateModelSpec,
)


def _jpeg(width: int, height: int) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (40, 80, 120)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _request(*, masked: bool = False) -> ImageEditRequest:
    mask = None
    if masked:
        mask = MaskSpec(
            strokes=[Stroke(pts=[(0.5, 0.5)], r=0.2)],
            transform=DisplayToSourceTransform(offset_x=0.0, offset_y=0.0, scale=1.0),
        )
    return ImageEditRequest(
        request_id="req-1",
        user_intent="make it golden hour",
        source=SourceImage(data=_jpeg(800, 600), mime_type="image/jpeg", width=800, height=600),
        mask=mask,
        aspect_ratio="4:3",
        image_size="2K",
    )


def _prediction(status: str, output: object = None, *, prediction_id: str = "p1") -> dict:
    return {
        "id": prediction_id,
        "status": status,
        "output": output,
        "error": None,
        "urls": {
            "get": f"{API_BASE}/predictions/{prediction_id}",
            "cancel": f"{API_BASE}/predictions/{prediction_id}/cancel",
        },
    }


def _single_image_provider() -> ReplicateImageEditorProvider:
    return ReplicateImageEditorProvider(
        api_token="test-token", spec=REPLICATE_MODELS["flux-kontext-pro"], timeout_s=5.0
    )


def _array_image_provider() -> ReplicateImageEditorProvider:
    return ReplicateImageEditorProvider(
        api_token="test-token", spec=REPLICATE_MODELS["seedream-4"], timeout_s=5.0
    )


def test_model_spec_requires_exactly_one_of_image_field_and_images_field() -> None:
    with pytest.raises(ValueError, match="exactly one"):
        ReplicateModelSpec(model_slug="x/y")
    with pytest.raises(ValueError, match="exactly one"):
        ReplicateModelSpec(model_slug="x/y", image_field="image", images_field="images")


def test_p_image_edit_uses_its_verified_multi_image_schema() -> None:
    spec = REPLICATE_MODELS["p-image-edit"]
    assert spec.model_slug == "prunaai/p-image-edit"
    assert spec.images_field == "images"
    assert spec.supports_reference_image is True


@respx.mock
async def test_replicate_provider_edit_resolves_immediately_for_a_single_image_model() -> None:
    """Prefer:wait is satisfied within the sync window — no poll needed."""
    create = respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        return_value=httpx.Response(
            201, json=_prediction("succeeded", "https://replicate.delivery/out.png")
        )
    )
    fetch = respx.get("https://replicate.delivery/out.png").mock(
        return_value=httpx.Response(200, content=_jpeg(848, 640))
    )

    provider = _single_image_provider()
    try:
        result = await provider.edit(_request())
        with Image.open(io.BytesIO(result.image)) as decoded:
            assert decoded.size == (result.width, result.height)
    finally:
        await provider.aclose()

    assert create.called
    assert fetch.called


@respx.mock
async def test_replicate_provider_single_image_field_never_sends_a_second_reference() -> None:
    route = respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        return_value=httpx.Response(
            201, json=_prediction("succeeded", "https://replicate.delivery/out.png")
        )
    )
    respx.get("https://replicate.delivery/out.png").mock(
        return_value=httpx.Response(200, content=_jpeg(100, 100))
    )

    provider = _single_image_provider()
    try:
        await provider.edit(_request(masked=True))
    finally:
        await provider.aclose()

    payload = json.loads(route.calls.last.request.content)
    assert isinstance(payload["input"]["input_image"], str)
    # No claim about a second, marked reference image, since this model's
    # schema has no slot to carry one.
    assert "Image 2" not in payload["input"]["prompt"]


@respx.mock
async def test_replicate_provider_array_image_field_sends_marked_reference_when_masked() -> None:
    route = respx.post(f"{API_BASE}/models/bytedance/seedream-4/predictions").mock(
        return_value=httpx.Response(
            201, json=_prediction("succeeded", ["https://replicate.delivery/out.png"])
        )
    )
    respx.get("https://replicate.delivery/out.png").mock(
        return_value=httpx.Response(200, content=_jpeg(100, 100))
    )

    provider = _array_image_provider()
    try:
        await provider.edit(_request(masked=False))
        unmasked = json.loads(route.calls.last.request.content)
        assert len(unmasked["input"]["image_input"]) == 1

        await provider.edit(_request(masked=True))
        masked = json.loads(route.calls.last.request.content)
        assert len(masked["input"]["image_input"]) == 2
        assert "Image 2" in masked["input"]["prompt"]
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_handles_a_list_output() -> None:
    respx.post(f"{API_BASE}/models/bytedance/seedream-4/predictions").mock(
        return_value=httpx.Response(
            201, json=_prediction("succeeded", ["https://replicate.delivery/a.png"])
        )
    )
    respx.get("https://replicate.delivery/a.png").mock(
        return_value=httpx.Response(200, content=_jpeg(320, 240))
    )
    provider = _array_image_provider()
    try:
        result = await provider.edit(_request())
        assert (result.width, result.height) == (320, 240)
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_polls_until_succeeded() -> None:
    create_route = respx.post(
        f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions"
    ).mock(return_value=httpx.Response(202, json=_prediction("starting")))
    poll_route = respx.get(f"{API_BASE}/predictions/p1").mock(
        side_effect=[
            httpx.Response(200, json=_prediction("processing")),
            httpx.Response(
                200, json=_prediction("succeeded", "https://replicate.delivery/out.png")
            ),
        ]
    )
    respx.get("https://replicate.delivery/out.png").mock(
        return_value=httpx.Response(200, content=_jpeg(100, 100))
    )

    provider = ReplicateImageEditorProvider(
        api_token="t", spec=REPLICATE_MODELS["flux-kontext-pro"], timeout_s=5.0
    )
    try:
        await provider.edit(_request())
    finally:
        await provider.aclose()

    assert create_route.called
    assert poll_route.call_count == 2


@respx.mock
async def test_replicate_provider_raises_bad_response_for_a_failed_prediction() -> None:
    respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        return_value=httpx.Response(201, json=_prediction("failed"))
    )
    provider = _single_image_provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.BAD_RESPONSE
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_classifies_a_safety_failure_as_content_blocked() -> None:
    body = _prediction("failed")
    body["error"] = "flagged for safety by our content filter"
    respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        return_value=httpx.Response(201, json=body)
    )
    provider = _single_image_provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.CONTENT_BLOCKED
    finally:
        await provider.aclose()


@pytest.mark.parametrize(
    "status,body,expected_kind,expected_retryable",
    [
        (429, {"detail": "throttled"}, ProviderFailure.RATE_LIMITED, True),
        (422, {"detail": "bad input"}, ProviderFailure.INVALID_REQUEST, False),
        (
            401,
            {"title": "Unauthenticated", "detail": "no token"},
            ProviderFailure.QUOTA_EXHAUSTED,
            False,
        ),
        (500, {"detail": "internal"}, ProviderFailure.UNAVAILABLE, True),
    ],
)
@respx.mock
async def test_replicate_provider_classifies_http_error_responses(
    status: int, body: dict, expected_kind: ProviderFailure, expected_retryable: bool
) -> None:
    respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        return_value=httpx.Response(status, json=body)
    )
    provider = _single_image_provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == expected_kind
        assert exc_info.value.retryable is expected_retryable
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_raises_timeout_as_a_typed_failure() -> None:
    respx.post(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro/predictions").mock(
        side_effect=httpx.TimeoutException("connect timed out")
    )
    provider = _single_image_provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.TIMEOUT
        assert exc_info.value.retryable is True
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_health_reports_reachability() -> None:
    respx.get(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro").mock(
        return_value=httpx.Response(200, json={})
    )
    provider = _single_image_provider()
    try:
        assert await provider.health() is True
    finally:
        await provider.aclose()


@respx.mock
async def test_replicate_provider_health_is_false_when_unreachable() -> None:
    respx.get(f"{API_BASE}/models/black-forest-labs/flux-kontext-pro").mock(
        side_effect=httpx.ConnectError("refused")
    )
    provider = _single_image_provider()
    try:
        assert await provider.health() is False
    finally:
        await provider.aclose()
