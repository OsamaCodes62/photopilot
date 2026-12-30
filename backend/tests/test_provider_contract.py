"""The provider contract: mock and Gemini must agree on everything a caller
can observe.

plan/06-milestone-2-backend.md §11 Step 4's acceptance criteria: both legs
pass; the image decodes; dimensions match the requested ratio within
tolerance; failures are typed `ProviderError`s; the result model carries none
of `{model, interaction_id, prompt_version, thinking_level, safety, usage}`;
and the suite makes zero outbound network calls.

The Gemini leg is driven entirely through `respx` against response bodies —
most hand-built against the documented shape, one (`_real_model_output_body`)
loaded verbatim from `tests/fixtures/gemini/model_output_response.json`, a
real recorded call that settled §13's "is the `steps[]` fallback real?"
question on 2026-09-17 (see that fixture's README and
`app/providers/gemini.py::_extract_image`). `respx.mock()`'s default
`assert_all_mocked=True` is itself the "no real network calls" guarantee: an
unmocked request raises rather than escaping to the internet.
"""

from __future__ import annotations

import base64
import io
import json
import math
from pathlib import Path

import httpx
import pytest
import respx
from PIL import Image
from pydantic import ValidationError

from app.config import Settings
from app.providers.base import (
    DisplayToSourceTransform,
    ImageEditRequest,
    ImageEditResult,
    MaskSpec,
    SourceImage,
    Stroke,
)
from app.providers.errors import ProviderError, ProviderFailure
from app.providers.gemini import (
    ENDPOINT,
    HEALTH_ENDPOINT,
    GeminiImageEditorProvider,
    thinking_level_for,
)
from app.providers.registry import aclose_all, get_available_providers, get_provider
from testing.mock_provider import MockImageGenerationProvider


def _jpeg(width: int, height: int) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (40, 80, 120)).save(buffer, format="JPEG")
    return buffer.getvalue()


def _request(
    *, request_id: str = "req-1", aspect_ratio: str = "4:3", image_size: str = "2K"
) -> ImageEditRequest:
    return ImageEditRequest(
        request_id=request_id,
        user_intent="make it golden hour",
        source=SourceImage(data=_jpeg(800, 600), mime_type="image/jpeg", width=800, height=600),
        aspect_ratio=aspect_ratio,
        image_size=image_size,
    )


def _mock_provider(**overrides: object) -> MockImageGenerationProvider:
    base: dict[str, object] = {"env": "ci", "provider": "mock", "mock_speed": 0.001}
    base.update(overrides)
    return MockImageGenerationProvider(Settings(**base))


def _gemini_success_body(width: int = 848, height: int = 640) -> dict:
    """Hand-built against the documented shape (§4.2): the top-level
    `interaction.output_image` location. Kept as a defensive fallback in
    `_extract_image`, but the one real response this suite has seen never
    took this path — see `_real_model_output_body` below."""
    return {
        "interaction": {
            "output_image": {
                "data": base64.b64encode(_jpeg(width, height)).decode("ascii"),
                "mime_type": "image/jpeg",
            }
        }
    }


_FIXTURES = Path(__file__).resolve().parent / "fixtures" / "gemini"


def _real_model_output_body() -> dict:
    """A real `gemini-3.1-flash-image` Interactions API response (redacted —
    see `tests/fixtures/gemini/README.md`). No `interaction` wrapper, no
    `output_image` anywhere: the image is `steps[].content[].data` on the
    `model_output` step. This is the shape `_extract_image` must handle."""
    return json.loads((_FIXTURES / "model_output_response.json").read_text())


# --------------------------------------------------------------- type-level


def test_image_edit_result_forbids_a_model_identifier_field() -> None:
    """The structural guarantee behind "the model is never named to the
    user": `extra="forbid"` means a careless adapter cannot attach a model id
    and have it leak through a response serialiser."""
    with pytest.raises(ValidationError):
        ImageEditResult(
            image=b"x",
            mime_type="image/jpeg",
            width=1,
            height=1,
            provider_latency_ms=1,
            model="gemini-3.1-flash-image",  # type: ignore[call-arg]
        )


def test_settings_refuses_to_construct_mock_provider_in_production() -> None:
    """The first of two independent guards (§3.3): a production/staging
    `Settings` that still says `provider="mock"` must fail at construction,
    before anything downstream ever runs."""
    with pytest.raises(ValidationError):
        Settings(env="production", provider="mock")


def test_settings_refuses_mock_provider_in_hosted_testing() -> None:
    """Testing relaxes attestation, not the real-backend/provider contract."""
    with pytest.raises(ValidationError):
        Settings(
            env="testing",
            provider="mock",
            gemini_api_key="k",
            jwt_signing_key="j",
            database_url="postgresql+asyncpg://user:pass@localhost/db",
        )


def test_registry_returns_gemini_for_valid_production_settings() -> None:
    settings = Settings(
        env="production",
        provider="gemini",
        gemini_api_key="test-key",
        jwt_signing_key="test-signing-key",
        attest_enforce=True,
        database_url="postgresql+asyncpg://user:pass@localhost/db",
    )
    provider = get_provider(settings)
    assert isinstance(provider, GeminiImageEditorProvider)


def test_registry_refuses_mock_even_if_settings_validation_is_bypassed() -> None:
    """The second, independent guard (§3.3): `get_provider` re-checks
    `is_production_like` itself rather than trusting that `Settings` was
    constructed honestly. `model_copy` deliberately bypasses the validator to
    simulate the belt failing, so this test is only meaningful if it exercises
    the braces on their own."""
    settings = Settings(env="ci", provider="mock").model_copy(update={"env": "production"})
    with pytest.raises(RuntimeError):
        get_provider(settings)


# -------------------------------------------------------------------- mock


async def test_mock_provider_edit_produces_a_decodable_image_of_the_requested_size() -> None:
    provider = _mock_provider()
    result = await provider.edit(_request(aspect_ratio="4:3", image_size="1K"))

    with Image.open(io.BytesIO(result.image)) as decoded:
        assert decoded.size == (result.width, result.height)
    assert result.mime_type == "image/jpeg"
    assert result.synthid is True


async def test_mock_provider_dimensions_match_the_requested_aspect_within_tolerance() -> None:
    provider = _mock_provider()
    result = await provider.edit(_request(aspect_ratio="16:9", image_size="1K"))

    got = result.width / result.height
    want = 16 / 9
    assert abs(got - want) / want < 0.02


async def test_mock_provider_is_idempotent_by_request_id() -> None:
    provider = _mock_provider()
    request = _request(request_id="stable-id")

    first = await provider.edit(request)
    second = await provider.edit(request)

    assert first.image == second.image
    assert (first.width, first.height) == (second.width, second.height)


async def test_mock_provider_masked_output_differs_for_different_request_ids() -> None:
    """Without a mask, the golden-hour transform is a pure function of the
    source pixels — the mock's RNG only drives a masked edit's imperfection
    (`_imperfect`) and the per-request delay, neither of which touches an
    unmasked edit's bytes, so an unmasked edit is idempotent *and* identical
    across different request_ids. A masked edit degrades coverage with
    request-seeded randomness (ADR-002 Consequences), which is where two
    different request_ids are expected to diverge."""
    provider = _mock_provider()
    masked = _request(request_id="a").model_copy(
        update={
            "mask": MaskSpec(
                strokes=[Stroke(pts=[(0.5, 0.5)], r=0.3)],
                transform=DisplayToSourceTransform(offset_x=0.0, offset_y=0.0, scale=1.0),
            )
        }
    )
    first = await provider.edit(masked)
    second = await provider.edit(masked.model_copy(update={"request_id": "b"}))
    assert first.image != second.image


async def test_mock_provider_unmasked_output_is_identical_across_request_ids() -> None:
    """The mirror image of the test above, stated as its own assertion so the
    "idempotent by request_id" claim and the "differs when masked" claim
    cannot silently drift apart."""
    provider = _mock_provider()
    first = await provider.edit(_request(request_id="a"))
    second = await provider.edit(_request(request_id="b"))
    assert first.image == second.image


@pytest.mark.parametrize(
    "token,expected",
    [
        ("#fail-timeout", ProviderFailure.TIMEOUT),
        ("#fail-safety", ProviderFailure.CONTENT_BLOCKED),
        ("#fail-rate", ProviderFailure.RATE_LIMITED),
        ("#fail-quota", ProviderFailure.QUOTA_EXHAUSTED),
    ],
)
async def test_mock_provider_magic_tokens_inject_the_matching_typed_failure(
    token: str, expected: ProviderFailure
) -> None:
    provider = _mock_provider()
    request = _request(request_id="magic").model_copy(update={"user_intent": f"do a thing {token}"})

    with pytest.raises(ProviderError) as exc_info:
        await provider.edit(request)
    assert exc_info.value.kind == expected


async def test_mock_provider_magic_tokens_are_inert_when_env_is_production() -> None:
    """§3.3: failure injection is gated behind `env != 'production'`, checked
    directly inside the provider as a third, independent guard — the
    `Settings` validator and the registry (see `test_provider_contract`'s
    `test_settings_refuses_to_construct_mock_provider_in_production` and
    `test_registry_refuses_mock_even_if_settings_validation_is_bypassed`)
    already stop a mock provider from ever booting with `env='production'`,
    so reaching this state at all requires the same `model_copy` bypass used
    there — this test proves the belt holds even if both braces somehow
    failed."""
    settings = Settings(env="ci", provider="mock", mock_speed=0.001).model_copy(
        update={"env": "production"}
    )
    provider = MockImageGenerationProvider(settings)
    request = _request(request_id="magic-prod").model_copy(
        update={"user_intent": "do a thing #fail-timeout"}
    )
    result = await provider.edit(request)
    assert isinstance(result, ImageEditResult)


# ------------------------------------------------------------------ gemini


def _gemini() -> GeminiImageEditorProvider:
    return GeminiImageEditorProvider(
        api_key="test-key", model="gemini-3.1-flash-image", timeout_s=5.0, store=False
    )


@respx.mock
async def test_gemini_provider_edit_produces_a_decodable_image() -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_gemini_success_body()))

    provider = _gemini()
    try:
        result = await provider.edit(_request())
        with Image.open(io.BytesIO(result.image)) as decoded:
            assert decoded.size == (result.width, result.height)
        assert result.synthid is True
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_dimensions_match_requested_aspect_within_tolerance() -> None:
    # 4:3 at a size close enough to the request to stay within the adapter's
    # own drift tolerance (it logs rather than raises past that point).
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_gemini_success_body(848, 640)))

    provider = _gemini()
    try:
        result = await provider.edit(_request(aspect_ratio="4:3"))
        got = result.width / result.height
        want = 4 / 3
        assert math.isclose(got, want, rel_tol=0.02)
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_extracts_image_from_a_real_recorded_response() -> None:
    """§13's open question is closed: `_extract_image` must handle the shape
    Google's API actually returns, not the one that had been guessed. The
    real response has no `interaction` wrapper and no `output_image` at any
    depth — the image is a `content` block on the `model_output` step, next
    to an unrelated `thought` step. See `tests/fixtures/gemini/README.md`."""
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_real_model_output_body()))

    provider = _gemini()
    try:
        result = await provider.edit(_request())
        with Image.open(io.BytesIO(result.image)) as decoded:
            assert decoded.size == (result.width, result.height)
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_ignores_non_model_output_steps() -> None:
    """A `thought` step (or any step type other than `model_output`) must
    never be mistaken for the image, even if it happened to carry a `content`
    list — the type check is what makes the walk in `_extract_image`
    deliberate rather than "the first content-shaped thing we found"."""
    body = {
        "steps": [
            {"type": "thought", "content": [{"type": "image", "data": "not-the-real-image"}]},
            {
                "type": "model_output",
                "content": [
                    {
                        "type": "image",
                        "mime_type": "image/jpeg",
                        "data": base64.b64encode(_jpeg(640, 480)).decode("ascii"),
                    }
                ],
            },
        ]
    }
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=body))

    provider = _gemini()
    try:
        result = await provider.edit(_request())
        assert (result.width, result.height) == (640, 480)
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_sends_a_marked_reference_image_only_when_masked() -> None:
    route = respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=_gemini_success_body()))

    provider = _gemini()
    try:
        await provider.edit(_request(request_id="unmasked"))
        unmasked_len = len(json.loads(route.calls.last.request.content)["input"])

        masked_request = _request(request_id="masked").model_copy(
            update={
                "mask": MaskSpec(
                    strokes=[Stroke(pts=[(0.5, 0.5)], r=0.2)],
                    transform=DisplayToSourceTransform(offset_x=0.0, offset_y=0.0, scale=1.0),
                )
            }
        )
        await provider.edit(masked_request)
        masked_len = len(json.loads(route.calls.last.request.content)["input"])

        assert masked_len == unmasked_len + 1
    finally:
        await provider.aclose()


@pytest.mark.parametrize(
    "status,body,expected_kind,expected_retryable",
    [
        (429, "rate limit exceeded", ProviderFailure.RATE_LIMITED, True),
        (400, "blocked for safety reasons", ProviderFailure.CONTENT_BLOCKED, False),
        (400, "malformed request", ProviderFailure.INVALID_REQUEST, False),
        (402, "quota exhausted", ProviderFailure.QUOTA_EXHAUSTED, False),
        (403, "billing required", ProviderFailure.QUOTA_EXHAUSTED, False),
        (500, "internal error", ProviderFailure.UNAVAILABLE, True),
    ],
)
@respx.mock
async def test_gemini_provider_classifies_error_responses(
    status: int, body: str, expected_kind: ProviderFailure, expected_retryable: bool
) -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(status, text=body))

    provider = _gemini()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == expected_kind
        assert exc_info.value.retryable is expected_retryable
        assert exc_info.value.http_status == status
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_raises_timeout_as_a_typed_failure() -> None:
    respx.post(ENDPOINT).mock(side_effect=httpx.TimeoutException("connect timed out"))

    provider = _gemini()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.TIMEOUT
        assert exc_info.value.retryable is True
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_raises_bad_response_when_no_image_is_present() -> None:
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json={"interaction": {}}))

    provider = _gemini()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.BAD_RESPONSE
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_raises_bad_response_for_invalid_base64() -> None:
    body = {
        "interaction": {"output_image": {"data": "not-valid-base64!!", "mime_type": "image/jpeg"}}
    }
    respx.post(ENDPOINT).mock(return_value=httpx.Response(200, json=body))

    provider = _gemini()
    try:
        with pytest.raises(ProviderError) as exc_info:
            await provider.edit(_request())
        assert exc_info.value.kind == ProviderFailure.BAD_RESPONSE
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_health_reports_reachability() -> None:
    respx.get(HEALTH_ENDPOINT).mock(return_value=httpx.Response(200, json={}))
    provider = _gemini()
    try:
        assert await provider.health() is True
    finally:
        await provider.aclose()


@respx.mock
async def test_gemini_provider_health_is_false_when_unreachable() -> None:
    respx.get(HEALTH_ENDPOINT).mock(side_effect=httpx.ConnectError("refused"))
    provider = _gemini()
    try:
        assert await provider.health() is False
    finally:
        await provider.aclose()


# ------------------------------------------------------------------- ADR-004


async def test_get_available_providers_is_gemini_only_when_nothing_else_is_configured() -> None:
    """One Gemini key unlocks the complete direct Gemini image family."""
    settings = Settings(
        env="ci",
        provider="gemini",
        gemini_api_key="test-key",
        database_url="sqlite+aiosqlite:///:memory:",
    )
    providers = get_available_providers(settings)
    try:
        assert set(providers) == {
            "gemini:gemini-3.1-flash-image",
            "gemini:gemini-3.1-flash-lite-image",
            "gemini:gemini-3-pro-image",
        }
        assert isinstance(providers["gemini:gemini-3.1-flash-image"], GeminiImageEditorProvider)
    finally:
        await aclose_all(providers)


async def test_get_available_providers_is_mock_only_in_mock_mode() -> None:
    settings = Settings(env="ci", provider="mock")
    providers = get_available_providers(settings)
    try:
        assert set(providers) == {"mock:mock"}
    finally:
        await aclose_all(providers)


async def test_get_available_providers_adds_replicate_routes_when_token_is_set() -> None:
    settings = Settings(
        env="ci",
        provider="mock",
        replicate_api_token="r8_test",
    )
    providers = get_available_providers(settings)
    try:
        assert "replicate:flux-kontext-pro" in providers
        assert "replicate:seedream-4" in providers
        assert "replicate:qwen-image-edit" in providers
        assert "replicate:grok-imagine-image-2" in providers
    finally:
        await aclose_all(providers)


async def test_get_available_providers_adds_openai_routes_when_key_is_set() -> None:
    settings = Settings(env="ci", provider="mock", openai_api_key="sk-test")
    providers = get_available_providers(settings)
    try:
        assert set(providers) >= {"openai:gpt-image-1.5-medium", "openai:gpt-image-1.5-high"}
    finally:
        await aclose_all(providers)


async def test_aclose_all_actually_closes_the_shared_openai_and_replicate_clients() -> None:
    """Regression: `openai.py`'s two quality tiers shared one `httpx.AsyncClient`
    with no `owns_client` guard, so `_owns_client` was `False` on both and
    `aclose_all` closed neither — the leak was silent because calling `aclose()`
    on an already-shared, never-owned client raises nothing. Asserting
    `is_closed` (not just that `aclose_all` runs without error) is what would
    have caught it; `replicate.py`'s equivalent `index == 0` guard is checked
    here too so the two adapters cannot drift apart again."""
    settings = Settings(
        env="ci", provider="mock", openai_api_key="sk-test", replicate_api_token="r8_test"
    )
    providers = get_available_providers(settings)
    clients = {
        key: p._client  # type: ignore[attr-defined]
        for key, p in providers.items()
        if key.startswith(("openai:", "replicate:"))
    }
    assert clients, "expected at least one openai/replicate route to check"
    await aclose_all(providers)
    for key, client in clients.items():
        assert isinstance(client, httpx.AsyncClient)
        assert client.is_closed, f"{key}'s shared http client was never closed"


def test_interactive_thinking_level_is_one_each_model_accepts() -> None:
    # The Pro image model rejects `minimal` ("Allowed values are: low, high"),
    # which failed every interactive edit routed to it.
    assert thinking_level_for("gemini-3-pro-image", "interactive") == "low"
    assert thinking_level_for("gemini-3.1-flash-image", "interactive") == "minimal"
    assert thinking_level_for("gemini-3-pro-image", "batch") == "high"
