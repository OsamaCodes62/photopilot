"""The OpenAI adapter, driven entirely through `respx` — no real network call,
mirroring `test_provider_contract.py`'s Gemini leg.
"""

from __future__ import annotations

import base64
import io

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
from app.providers.openai import ENDPOINT, HEALTH_ENDPOINT, OpenAIImageEditorProvider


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


def _provider(quality: str = "medium") -> OpenAIImageEditorProvider:
    return OpenAIImageEditorProvider(
        api_key="test-key", model="gpt-image-1.5", quality=quality, timeout_s=5.0
    )


def _success_body(width: int = 848, height: int = 640) -> dict:
    return {"created": 1, "data": [{"b64_json": base64.b64encode(_jpeg(width, height)).decode()}]}


@respx.mock
async def test_openai_provider_edit_produces_a_decodable_image() -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_success_body()))
    provider = _provider()
    try:
        result = await provider.edit(_request())
        with Image.open(io.BytesIO(result.image)) as decoded:
            assert decoded.size == (result.width, result.height)
        assert result.synthid is True
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_sends_the_configured_model_and_quality() -> None:
    route = respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_success_body()))
    provider = _provider(quality="high")
    try:
        await provider.edit(_request())
        sent = route.calls.last.request
        body = sent.content.decode("utf-8", errors="ignore")
        assert "gpt-image-1.5" in body
        assert "high" in body
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_sends_a_native_mask_file_only_when_masked() -> None:
    route = respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_success_body()))
    provider = _provider()
    try:
        await provider.edit(_request(masked=False))
        unmasked_body = route.calls.last.request.content
        assert b'name="mask"' not in unmasked_body

        await provider.edit(_request(masked=True))
        masked_body = route.calls.last.request.content
        assert b'name="mask"' in masked_body
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_prompt_never_claims_a_second_reference_image() -> None:
    """ADR-004: OpenAI gets a real alpha mask, never Gemini's marked-photo
    strategy — the prompt must not say "Image 2 is..."."""
    route = respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_success_body()))
    provider = _provider()
    try:
        await provider.edit(_request(masked=True))
        body = route.calls.last.request.content.decode("utf-8", errors="ignore")
        assert "Image 2" not in body
    finally:
        await provider.aclose()


@pytest.mark.parametrize(
    "status,body,expected_kind",
    [
        (
            429,
            {"error": {"message": "slow down", "type": "rate_limit_error"}},
            ProviderFailure.RATE_LIMITED,
        ),
        (
            503,
            {"error": {"message": "overloaded", "type": "server_error"}},
            ProviderFailure.UNAVAILABLE,
        ),
        (
            400,
            {"error": {"message": "blocked", "type": "content_policy_violation"}},
            ProviderFailure.CONTENT_BLOCKED,
        ),
        (
            400,
            {"error": {"message": "bad size", "type": "invalid_request_error"}},
            ProviderFailure.INVALID_REQUEST,
        ),
        (
            401,
            {"error": {"message": "bad key", "type": "invalid_api_key"}},
            ProviderFailure.QUOTA_EXHAUSTED,
        ),
        (500, {"error": {"message": "oops", "type": "server_error"}}, ProviderFailure.UNAVAILABLE),
    ],
)
@respx.mock
async def test_openai_provider_classifies_error_responses(
    status: int, body: dict, expected_kind: ProviderFailure
) -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(status, json=body))
    provider = _provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == expected_kind
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_raises_bad_response_for_missing_data() -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json={"created": 1, "data": []}))
    provider = _provider()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.BAD_RESPONSE
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_health_reports_reachability() -> None:
    respx.get(HEALTH_ENDPOINT).mock(return_value=httpx.Response(200, json={}))
    provider = _provider()
    try:
        assert await provider.health() is True
    finally:
        await provider.aclose()


@respx.mock
async def test_openai_provider_health_is_false_when_unreachable() -> None:
    respx.get(HEALTH_ENDPOINT).mock(side_effect=httpx.ConnectError("refused"))
    provider = _provider()
    try:
        assert await provider.health() is False
    finally:
        await provider.aclose()
