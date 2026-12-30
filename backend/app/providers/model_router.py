"""`model_router.rank()` — ADR-004's seam between `services/edits.py` and
`registry.get_available_providers`.

[ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md)
Decision section. Two of the proposal's three original inputs were replaced
there for reasons that document links out to; this module is where that
replacement is actually implemented:

* `task` -> `TaskHint`, guessed by `task_hint.classify_task` from a *copy* of
  `user_intent`. It scores as a *multiplier* — `task_fit_prior` — on a
  candidate's `quality_prior` (`catalog.ModelProfile.task_fit_prior`), never
  as a hard filter — a task hint is a soft, unvalidated guess (see that
  module's own caveat), and demoting a candidate is a safer failure mode than
  excluding it outright on a heuristic that has not been evaluated. Both
  `quality_prior` and `task_fit_prior` are named "prior" deliberately: neither
  is a measured benchmark, and the score they produce (below) is a ranking
  signal, not a claim about actual output quality.
* `quality` is now an explicit Standard / High request (ADR-003 amendment A3).
  Resolution is source-matched within that choice's 2K / 4K ceiling, and High
  ranks verified premium models first. `entitlement_tier` remains a separate,
  server-derived signal; selecting High never lets the client claim
  subscription status.
* `input_images` is accepted for interface stability but is always `1` today
  — nothing in this product composes two source photos into one edit yet.

**What IS a hard filter, not a score adjustment:** a candidate must actually
be able to produce the requested resolution (`catalog.meets_min_size`) and
must be `verified` (or the operator has explicitly opted into unverified
rows). Getting these two backwards — treating them as scoring nudges instead
of gates — is exactly how a cheap-but-1K model could win a request that
actually needed 4K, or how a stale, unconfirmed price could become a routing
fact. See `catalog.py`'s own docstring for the reasoning on each.

**The policy, in one sentence, for what survives both gates:** use the cheapest
sufficient model for simple edits, task-weighted quality-per-dollar for
standard edits, and premium capability first for complex edits. This is one
defensible policy, not the only one — see ADR-004's "Selection policy"
section (plan/decisions/ADR-004-multi-provider-model-router.md) for four
alternatives (a static task->model table, a bandit that learns from real
outcomes, an ensemble/fallback chain, cohort A/B) and why this one was
picked first.

**Router vs. reliability, kept deliberately separate.** `rank()` answers
"which model should be tried first, and in what order after that" — a pure
function of cost, quality and task fit. It has no opinion on retries,
timeouts or what to do when a call fails; that is `services/edits.py`'s
`_run_edit_inner`, which consumes the ordered list this module returns and
owns every operational decision about what happens when an attempt does not
succeed. Keeping the boundary here is what stops scoring logic and retry
logic from entangling as either one grows.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Final, Literal

from app.config import Settings
from app.providers.base import ImageEditorProvider, ImageSize
from app.providers.catalog import (
    CATALOG,
    CATALOG_BY_ROUTE_KEY,
    IntentComplexity,
    ModelProfile,
    TaskHint,
    meets_min_size,
)

EntitlementTier = Literal["free", "standard"]
GenerationQuality = Literal["standard", "high"]

#: Used only to *estimate* a spend-ceiling cost for a route that fell back to
#: `fallback_route_key` because nothing in `catalog.py` matched it (an
#: unrecognised `gemini_model` string, or `provider="mock"`, which is not
#: priced at all since it costs nothing real). Before ADR-004, every edit —
#: mock included — was estimated against this exact Gemini pricing table
#: (`app.imaging.geometry.estimated_cost_usd`); reusing the same profile here
#: keeps that spend-ceiling behaviour identical rather than silently zeroing
#: it out the moment routing degrades to a fallback.
_DEFAULT_PRICING_PROFILE: Final = CATALOG_BY_ROUTE_KEY["gemini:gemini-3.1-flash-image"]

#: A route this cheap-and-cheerful is still allowed to win on the free tier;
#: anything scoring below this is reserved for `standard`. Two points below
#: the catalog's midpoint (3), so the free tier still gets *a* real choice
#: among the cheap end of the catalog rather than being pinned to one model.
_FREE_TIER_MIN_QUALITY: Final = 2


@dataclass(frozen=True, slots=True)
class RoutingContext:
    entitlement_tier: EntitlementTier
    task_hint: TaskHint
    image_size: ImageSize
    has_mask: bool
    quality: GenerationQuality = "standard"
    complexity: IntentComplexity = IntentComplexity.STANDARD
    complexity_score: int = 0
    input_images: int = 1
    """Total image slots this request needs: the source, plus the marked
    reference a mask adds, plus any user-supplied reference photographs.
    `_eligible` drops a candidate that cannot hold them all — see
    `ModelProfile.max_input_images` for why a reference photo is a hard gate
    rather than something the prompt can describe instead."""


@dataclass(frozen=True, slots=True)
class ProviderChoice:
    route_key: str
    provider: str
    model_id: str
    estimated_cost_usd: float
    """What this route is expected to cost — `ModelProfile.cost_usd`'s
    result, named to match `Edit.estimated_cost_usd` (the column it feeds)
    and to make clear it is an operational estimate, not a prior: unlike
    `quality_prior`/`task_fit_prior`, this number is a real dollar figure a
    vendor actually bills, not a plausible guess."""
    score: float
    """`quality_prior * task_fit_prior / estimated_cost_usd` — 0.0 for the
    settings-provider fallback path, which was never scored against a
    catalog entry. Logged so a routing decision is auditable after the
    fact, not just describable in a `reason` string."""
    reason: str
    """One line for the `edit.enqueued` log: why this route ranked where it
    did. Never reaches a client — same rule as everything else in
    `ImageEditResult` (base.py)."""


def fallback_route_key(settings: Settings) -> str:
    """The route `get_provider(settings)` already guarantees exists,
    independent of the catalog. `rank` always ends its list with this, so a
    reliability layer that exhausts every scored candidate still has one
    place left to try before an edit genuinely fails."""
    if settings.provider == "mock":
        return "mock:mock"
    return f"gemini:{settings.gemini_model}"


def provider_timeout_s(settings: Settings, provider: str) -> float:
    """`gemini_timeout_s` is also the fallback for any provider without its
    own `Settings` field — "mock" included. Pre-ADR-004, the job budget was
    unconditionally `gemini_timeout_s + job_grace_s` regardless of which
    provider actually ran; keeping that as the fallback (rather than a new,
    separate constant) is what lets a test tune `gemini_timeout_s` to force
    a tight budget against *any* provider, mock included, exactly as it did
    before this router existed."""
    if provider == "openai":
        return settings.openai_timeout_s
    if provider == "replicate":
        return settings.replicate_timeout_s
    return settings.gemini_timeout_s


def _fallback_choice(settings: Settings, ctx: RoutingContext, *, reason: str) -> ProviderChoice:
    route = fallback_route_key(settings)
    cost = _DEFAULT_PRICING_PROFILE.cost_usd(ctx.image_size, has_mask=ctx.has_mask)
    provider, _, model_id = route.partition(":")
    return ProviderChoice(
        route_key=route,
        provider=provider,
        model_id=model_id,
        estimated_cost_usd=cost,
        score=0.0,
        reason=reason,
    )


def _eligible(
    profile: ModelProfile,
    available: Mapping[str, ImageEditorProvider],
    settings: Settings,
    ctx: RoutingContext,
) -> bool:
    """The hard gates. None is a score adjustment — a candidate that fails
    any of them is never a candidate at all, regardless of how cheap or
    well-matched it would otherwise look."""
    if profile.route_key not in available:
        return False
    if not profile.verified and not settings.router_allow_unverified_models:
        return False
    if ctx.input_images > profile.max_input_images:
        return False
    return meets_min_size(profile.max_image_size, ctx.image_size)


def _scored(profile: ModelProfile, ctx: RoutingContext) -> tuple[float, float]:
    """`(score, estimated_cost_usd)` for a candidate that has already passed
    `_eligible`. `score = quality_prior * task_fit_prior / estimated_cost_usd`
    — see `ProviderChoice.score`'s own docstring for why each term is named
    the way it is."""
    cost = profile.cost_usd(ctx.image_size, has_mask=ctx.has_mask)
    quality = (
        profile.quality_prior
        * profile.task_fit_prior(ctx.task_hint)
        * profile.complexity_fit_prior(ctx.complexity)
    )
    score = quality / cost if cost > 0 else quality
    return score, cost


def rank(
    available: Mapping[str, ImageEditorProvider],
    settings: Settings,
    ctx: RoutingContext,
) -> list[ProviderChoice]:
    """Every viable route, best first. Always non-empty, and always ends
    with `fallback_route_key`'s route if nothing else already occupies that
    exact slot — see the module docstring's "router vs. reliability" note for
    what a caller is expected to do with a list rather than a single pick."""
    candidates = [p for p in CATALOG if _eligible(p, available, settings, ctx)]

    if not candidates:
        # Nothing survived both gates — no candidate configured, or none at
        # the requested resolution/verification level. Routine, not an error
        # (see fallback_route_key); one-element list so callers never need a
        # separate empty-list branch.
        return [
            _fallback_choice(
                settings,
                ctx,
                reason="no eligible catalog entry; used the settings.provider fallback",
            )
        ]

    scored = [(*_scored(p, ctx), p) for p in candidates]

    if ctx.quality == "high":
        premium_rows = [row for row in scored if row[2].quality_prior >= 5]
        pool = premium_rows or scored
        ordered = sorted(
            pool,
            key=lambda row: (
                -row[2].quality_prior,
                -row[2].task_fit_prior(ctx.task_hint) * row[2].complexity_fit_prior(ctx.complexity),
                row[1],
            ),
        )
        reason_prefix = (
            f"high quality at {ctx.image_size}, {len(pool)} premium resolution-capable candidate(s)"
        )
    elif ctx.complexity is IntentComplexity.SIMPLE:
        minimum_quality = _FREE_TIER_MIN_QUALITY
        eligible_rows = [row for row in scored if row[2].quality_prior >= minimum_quality]
        pool = eligible_rows or scored
        ordered = sorted(pool, key=lambda row: (row[1], -row[2].quality_prior))
        reason_prefix = f"simple intent, {len(pool)} sufficiently capable candidate(s)"
    elif ctx.complexity is IntentComplexity.COMPLEX:
        premium_rows = [row for row in scored if row[2].quality_prior >= 5]
        pool = premium_rows or scored
        ordered = sorted(
            pool,
            key=lambda row: (
                -row[2].quality_prior
                * row[2].task_fit_prior(ctx.task_hint)
                * row[2].complexity_fit_prior(ctx.complexity),
                row[1],
            ),
        )
        reason_prefix = f"complex intent, {len(pool)} premium candidate(s)"
    else:
        ordered = sorted(scored, key=lambda row: (-row[0], row[1]))
        reason_prefix = f"standard intent, {len(scored)} eligible candidate(s)"

    ranked = [
        ProviderChoice(
            route_key=profile.route_key,
            provider=profile.provider,
            model_id=profile.model_id,
            estimated_cost_usd=cost,
            score=score,
            reason=(
                f"{reason_prefix}; rank {index + 1}: {profile.model_id} "
                f"(quality_prior={profile.quality_prior}, "
                f"task_fit_prior={profile.task_fit_prior(ctx.task_hint):.2f}, "
                f"complexity_fit_prior={profile.complexity_fit_prior(ctx.complexity):.2f}, "
                f"estimated_cost_usd=${cost:.4f}, score={score:.2f}) "
                f"for task={ctx.task_hint.value}, complexity={ctx.complexity.value}"
            ),
        )
        for index, (score, cost, profile) in enumerate(ordered)
    ]

    if fallback_route_key(settings) not in {choice.route_key for choice in ranked}:
        ranked.append(
            _fallback_choice(settings, ctx, reason="last-resort: settings.provider fallback")
        )

    return ranked


def choose(
    available: Mapping[str, ImageEditorProvider],
    settings: Settings,
    ctx: RoutingContext,
) -> ProviderChoice:
    """The single best route — `rank(...)[0]`. Kept as a separate name
    because most callers (and most of this module's own tests) only need the
    top pick; `services/edits.py`'s fallback executor is the one caller that
    needs the full ordering `rank` returns."""
    return rank(available, settings, ctx)[0]


__all__ = [
    "EntitlementTier",
    "GenerationQuality",
    "ProviderChoice",
    "RoutingContext",
    "choose",
    "fallback_route_key",
    "provider_timeout_s",
    "rank",
]
