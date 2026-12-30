"""The only place in the service that knows the mock exists.

plan/06-milestone-2-backend.md §3.3 and §3.4. Two independent guards protect
the same failure, because that failure is invisible from the outside: a service
booted in production against the mock serves every user a Pillow-filtered copy
of their own photograph, debits a real credit for it, and returns 200. Nothing
alerts. `Settings._production_is_real` refuses to boot at all, and
`get_provider` refuses again here — belt and braces on a silent outage that
looks like success.

The `testing.mock_provider` import lives inside the function body on purpose:
nothing under `app/` imports it at module scope, so a production image built
without the `testing/` directory still starts.
"""

from __future__ import annotations

from typing import assert_never

from app.config import Settings
from app.providers.base import ImageEditorProvider
from app.providers.gemini import GeminiImageEditorProvider


def get_available_providers(settings: Settings) -> dict[str, ImageEditorProvider]:
    """Every route [ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md)'s
    `model_router.choose` may pick between, keyed by `catalog.ModelProfile.route_key`.

    Gated entirely by presence of the relevant API key/token: an operator who
    sets nothing beyond `get_provider`'s existing requirements gets exactly
    one entry back — the same route `get_provider` itself would return — so
    routing is a no-op until a second credential actually exists. This is the
    "additive and gated" rollout ADR-004's Decision section calls for, and it
    needs no separate feature flag to get there.

    Every adapter built here lives for the process's lifetime, same as
    `get_provider`'s result (`deps.build_services` calls this once at
    startup) — each `*_providers` builder below owns constructing its own
    shared `httpx.AsyncClient` for exactly that reason.
    """
    from app.providers.model_router import fallback_route_key

    providers: dict[str, ImageEditorProvider] = {
        fallback_route_key(settings): get_provider(settings)
    }

    if settings.gemini_api_key is not None:
        # One Gemini credential unlocks Lite, Flash and Pro. Keep the
        # settings-selected adapter intact, then add every other catalogued
        # Gemini model so intent routing can choose among them.
        from app.providers.catalog import CATALOG

        for profile in CATALOG:
            if profile.provider != "gemini" or profile.route_key in providers:
                continue
            providers[profile.route_key] = GeminiImageEditorProvider(
                api_key=settings.gemini_api_key.get_secret_value(),
                model=profile.model_id,
                timeout_s=settings.gemini_timeout_s,
                store=settings.gemini_store,
            )

    if settings.openai_api_key is not None:
        from app.providers.openai import build_openai_providers

        providers.update(build_openai_providers(settings))

    if settings.replicate_api_token is not None:
        from app.providers.replicate import build_replicate_providers

        providers.update(build_replicate_providers(settings))

    return providers


async def aclose_all(providers: dict[str, ImageEditorProvider]) -> None:
    """Mirrors `main.py`'s existing `getattr(..., "aclose", None)` teardown,
    generalised to every adapter `get_available_providers` may have built.
    Adapters that share one `httpx.AsyncClient` across several catalog
    entries (`openai.py`, `replicate.py`) only actually close it once — see
    each module's own `_owns_client` guard, the same pattern `gemini.py`
    already uses."""
    for adapter in providers.values():
        close = getattr(adapter, "aclose", None)
        if close is not None:
            await close()


def get_provider(settings: Settings) -> ImageEditorProvider:
    if settings.provider == "gemini":
        if settings.gemini_api_key is None:
            raise RuntimeError("the gemini provider requires PHOTOPILOT_GEMINI_API_KEY")
        return GeminiImageEditorProvider(
            api_key=settings.gemini_api_key.get_secret_value(),
            model=settings.gemini_model,
            timeout_s=settings.gemini_timeout_s,
            store=settings.gemini_store,
        )

    if settings.provider == "mock":
        # §3.3 writes this test as `env == "production"`. Staging is included
        # here because staging is where a release is signed off: a staging
        # build that quietly returns mock edits certifies a pipeline that was
        # never exercised. `is_production_like` is also the exact predicate
        # `Settings` validates against, so the two guards cannot drift apart.
        if settings.is_production_like:
            raise RuntimeError(f"mock provider is not available in {settings.env}")
        from testing.mock_provider import MockImageGenerationProvider  # local import

        # §3.3 writes `MockImageGenerationProvider()`; the shipped mock takes
        # `Settings` because its speed and its three failure levers are
        # configuration (`mock_speed`, `mock_failure_rate`, `mock_failure_kind`),
        # and reading them from anywhere but `Settings` would put an
        # `os.environ` lookup in the request path.
        provider: ImageEditorProvider = MockImageGenerationProvider(settings)
        return provider

    # §3.3 ends with `raise RuntimeError(f"unknown provider: ...")`, which
    # `mypy --strict` (with `warn_unreachable`) correctly calls dead code —
    # `ProviderName` is a two-value Literal and both are handled above.
    # `assert_never` is the same guard with the failure moved to compile time:
    # add a third provider and this line becomes a type error at the one place
    # that has to learn about it.
    assert_never(settings.provider)
