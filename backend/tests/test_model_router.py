"""ADR-004's router: catalog data integrity, the task heuristic, and the
selection policy itself — all pure logic, no network, mirroring
`test_provider_contract.py`'s split between wire tests and everything else.
"""

from __future__ import annotations

import pytest

from app.config import Settings
from app.providers.catalog import (
    CATALOG,
    IntentComplexity,
    ModelProfile,
    PricingModel,
    TaskHint,
    meets_min_size,
)
from app.providers.model_router import (
    RoutingContext,
    choose,
    fallback_route_key,
    provider_timeout_s,
    rank,
)
from app.providers.task_hint import analyze_intent, classify_task

# ------------------------------------------------------------------ catalog


def test_every_catalog_route_key_is_provider_colon_model_id() -> None:
    for profile in CATALOG:
        assert profile.route_key == f"{profile.provider}:{profile.model_id}"


def test_pricing_model_rejects_both_flat_and_tiered() -> None:
    with pytest.raises(ValueError, match="exactly one"):
        PricingModel(flat_usd=0.01, tiered_usd={"1K": 0.01})


def test_pricing_model_rejects_neither_flat_nor_tiered() -> None:
    with pytest.raises(ValueError, match="exactly one"):
        PricingModel()


def test_model_profile_rejects_a_mismatched_route_key() -> None:
    with pytest.raises(ValueError, match="route_key"):
        ModelProfile(
            route_key="gemini:wrong-id",
            provider="gemini",
            model_id="gemini-3.1-flash-image",
            pricing=PricingModel(flat_usd=0.01),
            quality_prior=1,
            max_image_size="1K",
        )


def test_flat_pricing_ignores_mask_surcharge() -> None:
    """Unlike Gemini's tiered pricing, a flat-rate model's cost must not
    double for a masked edit — none of the Replicate/OpenAI research found a
    per-reference-image surcharge on a flat per-output-image rate."""
    profile = next(p for p in CATALOG if p.route_key == "replicate:flux-kontext-pro")
    assert profile.cost_usd("1K", has_mask=False) == profile.cost_usd("1K", has_mask=True)


def test_tiered_pricing_doubles_input_cost_when_masked() -> None:
    profile = next(p for p in CATALOG if p.route_key == "gemini:gemini-3.1-flash-image")
    unmasked = profile.cost_usd("1K", has_mask=False)
    masked = profile.cost_usd("1K", has_mask=True)
    assert masked > unmasked


def test_task_fit_prior_is_neutral_for_an_unlisted_task() -> None:
    profile = next(p for p in CATALOG if p.route_key == "replicate:grok-imagine-image-2")
    assert profile.task_fit_prior(TaskHint.PORTRAIT) == 1.0


def test_unverified_rows_exist_and_are_flagged() -> None:
    """Weak pricing/schema evidence must be represented in catalog data."""
    unverified = {p.route_key for p in CATALOG if not p.verified}
    assert unverified == {"replicate:qwen-image-edit"}


def test_meets_min_size_ordinal_comparison() -> None:
    assert meets_min_size("4K", "1K") is True
    assert meets_min_size("1K", "4K") is False
    assert meets_min_size("2K", "2K") is True


# --------------------------------------------------------------- task_hint


@pytest.mark.parametrize(
    "intent,expected",
    [
        ("remove the person on the left", TaskHint.REMOVE_OBJECT),
        ("change the background to a beach", TaskHint.BACKGROUND),
        ("add elegant text at the top", TaskHint.TEXT_IN_IMAGE),
        ("smooth my skin and whiten my teeth", TaskHint.PORTRAIT),
        ("make it golden hour and cinematic", TaskHint.STYLE_OR_COLOR),
        ("make my cat wear a hat", TaskHint.GENERAL_EDIT),
        ("", TaskHint.GENERAL_EDIT),
    ],
)
def test_classify_task(intent: str, expected: TaskHint) -> None:
    assert classify_task(intent) == expected


def test_classify_task_is_case_insensitive() -> None:
    assert classify_task("REMOVE THE CAR") == TaskHint.REMOVE_OBJECT


def test_classify_task_never_mutates_its_input() -> None:
    intent = "Remove the Background"
    classify_task(intent)
    assert intent == "Remove the Background"


@pytest.mark.parametrize(
    "intent,has_mask,expected",
    [
        ("make it warmer", False, IntentComplexity.SIMPLE),
        ("add a sign with text saying OPEN", False, IntentComplexity.STANDARD),
        (
            "Replace the background, preserve the same face exactly, and add a branded sign",
            False,
            IntentComplexity.COMPLEX,
        ),
        ("remove this", True, IntentComplexity.SIMPLE),
    ],
)
def test_analyze_intent_complexity(intent: str, has_mask: bool, expected: IntentComplexity) -> None:
    assert analyze_intent(intent, has_mask=has_mask).complexity is expected


# ------------------------------------------------------------- rank/choose


def _settings(**overrides: object) -> Settings:
    base: dict[str, object] = {"env": "ci", "provider": "mock"}
    base.update(overrides)
    return Settings(**base)  # type: ignore[arg-type]


def _ctx(**overrides: object) -> RoutingContext:
    base: dict[str, object] = {
        "entitlement_tier": "free",
        "task_hint": TaskHint.GENERAL_EDIT,
        "image_size": "1K",
        "has_mask": False,
    }
    base.update(overrides)
    return RoutingContext(**base)  # type: ignore[arg-type]


def test_fallback_route_key_is_mock_when_provider_is_mock() -> None:
    assert fallback_route_key(_settings(provider="mock")) == "mock:mock"


def test_fallback_route_key_is_gemini_model_when_provider_is_gemini() -> None:
    settings = _settings(provider="gemini", gemini_api_key="k", gemini_model="custom-model")
    assert fallback_route_key(settings) == "gemini:custom-model"


def test_choose_falls_back_to_settings_provider_when_nothing_is_available() -> None:
    settings = _settings(provider="mock")
    choice = choose({}, settings, _ctx())
    assert choice.route_key == "mock:mock"
    assert choice.provider == "mock"
    assert choice.model_id == "mock"
    assert choice.estimated_cost_usd > 0  # ADR-004: never silently zeroed out


def test_rank_falls_back_to_a_single_element_list_when_nothing_is_available() -> None:
    settings = _settings(provider="mock")
    ranked = rank({}, settings, _ctx())
    assert [c.route_key for c in ranked] == ["mock:mock"]


def test_choose_never_picks_a_route_key_absent_from_available() -> None:
    settings = _settings(provider="mock")
    available = {"replicate:flux-kontext-pro": object()}
    choice = choose(available, settings, _ctx(entitlement_tier="standard"))  # type: ignore[arg-type]
    assert choice.route_key in available


def test_choose_simple_intent_prefers_the_cheapest_eligible_candidate() -> None:
    settings = _settings(provider="mock")
    available = {
        "gemini:gemini-3.1-flash-image": object(),
        "gemini:gemini-3.1-flash-lite-image": object(),
        "replicate:flux-kontext-max": object(),
    }
    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(entitlement_tier="free", complexity=IntentComplexity.SIMPLE),
    )
    # The lite tier ($0.0336) is both the cheapest and above the free-tier
    # quality floor (quality_prior=2) — it should win over the pricier flagship
    # and the much pricier flux-kontext-max.
    assert choice.route_key == "gemini:gemini-3.1-flash-lite-image"


def test_simple_paid_intent_does_not_spend_more_only_because_it_is_paid() -> None:
    settings = _settings(provider="mock")
    available = {
        "gemini:gemini-3.1-flash-image": object(),
        "gemini:gemini-3.1-flash-lite-image": object(),
    }
    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(entitlement_tier="standard", complexity=IntentComplexity.SIMPLE),
    )
    assert choice.route_key == "gemini:gemini-3.1-flash-lite-image"


def test_choose_complex_intent_prefers_nano_banana_pro() -> None:
    settings = _settings(provider="mock")
    available = {
        "gemini:gemini-3.1-flash-image": object(),
        "gemini:gemini-3-pro-image": object(),
    }
    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(
            entitlement_tier="standard",
            complexity=IntentComplexity.COMPLEX,
            task_hint=TaskHint.TEXT_IN_IMAGE,
        ),
    )
    assert choice.route_key == "gemini:gemini-3-pro-image"


def test_choose_standard_tier_rewards_a_matching_capability_prior() -> None:
    settings = _settings(provider="mock", router_allow_unverified_models=True)
    # qwen-image-edit's prior for TEXT_IN_IMAGE (1.4) beats flux-kontext-max's
    # explicit *penalty* for the same task (0.8), even though flux-kontext-max
    # has a higher raw quality_prior (5 vs 3): 3*1.4/0.03=140 vs 5*0.8/0.08=50.
    # `router_allow_unverified_models=True` is required here because
    # qwen-image-edit is `verified=False` — this test is about scoring, not
    # about the verification gate (see test_rank_excludes_unverified_rows_by_default).
    available = {
        "replicate:qwen-image-edit": object(),
        "replicate:flux-kontext-max": object(),
    }
    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(entitlement_tier="standard", task_hint=TaskHint.TEXT_IN_IMAGE),
    )
    assert choice.route_key == "replicate:qwen-image-edit"


def test_choose_standard_tier_falls_back_to_quality_per_dollar_with_no_prior() -> None:
    settings = _settings(provider="mock")
    # Neither flux-kontext-pro nor the Gemini lite tier has a prior for
    # BACKGROUND, so this compares raw quality_prior/cost: 4/0.04=100 beats
    # 2/0.0336≈59.5.
    available = {
        "replicate:flux-kontext-pro": object(),
        "gemini:gemini-3.1-flash-lite-image": object(),
    }
    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(entitlement_tier="standard", task_hint=TaskHint.BACKGROUND),
    )
    assert choice.route_key == "replicate:flux-kontext-pro"


def test_rank_excludes_a_model_that_cannot_meet_the_requested_resolution() -> None:
    """The hard resolution gate: flux-kontext-pro tops out at 1K (its schema
    has no resolution parameter — see catalog.py), so a 4K request must never
    select it, however good its score would otherwise look."""
    settings = _settings(provider="mock")
    available = {
        "replicate:flux-kontext-pro": object(),
        "replicate:seedream-4": object(),  # confirmed up to 4K
    }
    choice = choose(  # type: ignore[arg-type]
        available, settings, _ctx(entitlement_tier="standard", image_size="4K")
    )
    assert choice.route_key == "replicate:seedream-4"


def test_high_quality_selects_the_premium_4k_model_even_for_a_simple_prompt() -> None:
    settings = _settings(provider="mock")
    available = {
        "gemini:gemini-3.1-flash-image": object(),
        "gemini:gemini-3-pro-image": object(),
        "replicate:seedream-4": object(),
        "replicate:seedream-4.5": object(),
    }

    choice = choose(  # type: ignore[arg-type]
        available,
        settings,
        _ctx(
            quality="high",
            image_size="4K",
            complexity=IntentComplexity.SIMPLE,
        ),
    )

    assert choice.route_key == "gemini:gemini-3-pro-image"
    assert "high quality" in choice.reason


def test_rank_excludes_unverified_rows_by_default() -> None:
    settings = _settings(provider="mock")
    available = {"replicate:qwen-image-edit": object()}  # verified=False
    ranked = rank(available, settings, _ctx(entitlement_tier="standard"))
    # Nothing eligible survives -> falls back to the settings.provider route.
    assert [c.route_key for c in ranked] == ["mock:mock"]


def test_rank_includes_unverified_rows_when_explicitly_allowed() -> None:
    settings = _settings(provider="mock", router_allow_unverified_models=True)
    available = {"replicate:qwen-image-edit": object()}
    ranked = rank(available, settings, _ctx(entitlement_tier="standard"))
    assert ranked[0].route_key == "replicate:qwen-image-edit"


def test_rank_always_ends_with_the_settings_fallback_route() -> None:
    settings = _settings(provider="gemini", gemini_api_key="k")
    available = {
        "gemini:gemini-3.1-flash-image": object(),  # == fallback_route_key here
        "replicate:flux-kontext-pro": object(),
    }
    ranked = rank(available, settings, _ctx(entitlement_tier="standard"))
    assert fallback_route_key(settings) in {c.route_key for c in ranked}
    # Not duplicated: the fallback route already appears once as a scored
    # candidate, so it must not also be appended a second time.
    route_keys = [c.route_key for c in ranked]
    assert route_keys.count(fallback_route_key(settings)) == 1


def test_rank_appends_the_fallback_route_when_it_is_not_already_scored() -> None:
    """A deploy with only Replicate credentials configured (no Gemini key) —
    `fallback_route_key` still names a Gemini route, which is never in
    `available` here, so `rank` must append its own synthetic entry rather
    than silently omitting a last-resort option."""
    settings = _settings(provider="mock")
    available = {"replicate:flux-kontext-pro": object()}
    ranked = rank(available, settings, _ctx(entitlement_tier="standard"))
    assert ranked[-1].route_key == "mock:mock"
    assert ranked[0].route_key == "replicate:flux-kontext-pro"


# --------------------------------------------------------- provider_timeout_s


def test_provider_timeout_s_uses_the_dedicated_setting_for_openai_and_replicate() -> None:
    settings = _settings(openai_timeout_s=12.0, replicate_timeout_s=34.0, gemini_timeout_s=56.0)
    assert provider_timeout_s(settings, "openai") == 12.0
    assert provider_timeout_s(settings, "replicate") == 34.0


def test_provider_timeout_s_falls_back_to_gemini_timeout_for_mock() -> None:
    """Pre-ADR-004, the job budget was always `gemini_timeout_s` regardless of
    provider — preserved here so a test can still force a tight mock budget."""
    settings = _settings(gemini_timeout_s=0.5)
    assert provider_timeout_s(settings, "mock") == 0.5
