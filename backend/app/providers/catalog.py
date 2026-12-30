"""The model catalog: every `(provider, model)` the router can choose between,
scored from exactly three components — `quality_prior`, `task_fit_prior`, and
`estimated_cost` (see `ModelProfile.cost_usd` and `model_router.rank`) — plus
the resolution it can actually deliver.

[ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md).
Pricing below is the table that ADR verified against live vendor and Replicate
pricing pages on 2026-09-10 and refreshed on 2026-09-18 — see that document
and plan 14 for sources and per-row
confidence. Cost is always normalised to **USD per output image at the given
`ImageSize` tier** before comparison — the one unit every vendor's own pricing
was converted into during that research, so "cheaper" never means "cheaper
per megapixel at a resolution nobody asked for" or "cheaper because it quietly
serves 1K when 4K was requested." `max_image_size` (below) is what stops the
second failure mode: a model that cannot produce the requested tier is never
a candidate for that request, full stop, regardless of how good its score
would otherwise be.

**`quality_prior` and `capability_priors` (each a `task_fit_prior`) are not
measured. They are vendor priors — plausible starting guesses from marketing
copy and tier naming, not benchmark output — and the "_prior" in both names
is load-bearing, not decorative.** A "max"/"pro"/"high" tier outranks that
vendor's "standard" tier, which outranks its "lite"/"low" tier; a prior above
1.0 means "this vendor specifically markets this model for this kind of
edit", below 1.0 means "no such claim, treat as weaker than its general
`quality_prior` suggests for this specific task." Neither is a claim that
model X produces a better photograph than model Y, and `verified=True` (below)
is not a claim about photograph quality either — it means only "this row's
price and wire schema are trustworthy enough for automated routing." ADR-002
required exactly this discipline before trusting the mask strategy in
production (a real evaluation set, not a plausible guess); the same
"validation gate" applies here. Treat this catalog as the router's starting
configuration, not a settled fact — and revisit it once real per-edit quality
feedback exists to route against (ADR-004's Q-P9).

**`verified` is the field that keeps an unconfirmed number from silently
becoming a production pricing fact.** Every row below traces to a specific
confidence note in ADR-004's research; any row resting on stale or
unconfirmed sources is marked `verified=False` and
excluded from routing by default — see `model_router.rank`.
"""

from __future__ import annotations

import enum
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Final

from app.providers.base import ImageSize


class TaskHint(enum.StrEnum):
    """A coarse, internal-only bucket for what kind of edit this looks like.

    Never sent to a provider, never stored verbatim from the client, and never
    used to alter `ImageEditRequest.user_intent` — that field stays "verbatim,
    never pre-processed" exactly as `base.py` documents. This enum exists
    purely so the router can prefer a model one vendor specifically markets
    for a given kind of edit; the prompt a chosen provider receives is
    identical regardless of which hint fired.
    """

    GENERAL_EDIT = "general_edit"
    BACKGROUND = "background"
    REMOVE_OBJECT = "remove_object"
    STYLE_OR_COLOR = "style_or_color"
    PORTRAIT = "portrait"
    TEXT_IN_IMAGE = "text_in_image"


class IntentComplexity(enum.StrEnum):
    """Coarse amount of visual reasoning inferred from the request."""

    SIMPLE = "simple"
    STANDARD = "standard"
    COMPLEX = "complex"


#: Ordinal so `meets_min_size` can compare two `ImageSize` labels without a
#: per-pair table. Widened whenever `app.providers.base.ImageSize` is.
_SIZE_RANK: Final[dict[ImageSize, int]] = {"512px": 0, "1K": 1, "2K": 2, "4K": 3}


def meets_min_size(model_max: ImageSize, requested: ImageSize) -> bool:
    """Whether a model whose largest confirmed output is `model_max` can
    honestly serve a request for `requested`.

    This is the hard resolution *gate*, not a scoring nudge — a model that
    tops out at 1K is never a candidate for a 4K request, however good its
    quality-per-dollar looks, because silently substituting a lower
    resolution than the request's own entitlement tier promised
    (`services/edits.py:image_size_for`) is a correctness failure, not a cost
    optimisation.
    """
    return _SIZE_RANK[model_max] >= _SIZE_RANK[requested]


@dataclass(frozen=True, slots=True)
class PricingModel:
    """Exactly one of `flat_usd` or `tiered_usd` is set.

    Both are already normalised to **USD per output image at the given
    `ImageSize`** — the unit `model_router.rank` compares candidates in.
    Neither is per-megapixel, per-token or per-compute-second; converting
    each vendor's own billing unit into this one is what the ADR-004 research
    table did before any number reached this file, and is exactly the
    normalisation step a raw "which price is smaller" comparison would skip.

    `flat_usd`: the model bills per output image regardless of resolution —
    true of every Replicate-hosted model and of OpenAI's Images API, per the
    ADR-004 research. A brush mask costs nothing extra on these: the adapter
    still sends one reference image, but nothing in the vendor's own pricing
    varies with input-image count for a flat per-output-image rate.

    `tiered_usd`: the model bills by input+output tokens and the per-image
    price varies by resolution — true of the Gemini family. A masked edit
    sends a second reference image (ADR-002), which the token-metered
    provider bills as a second input image; `input_image_usd` reproduces that
    model-specific surcharge.
    """

    flat_usd: float | None = None
    tiered_usd: dict[ImageSize, float] | None = None
    input_image_usd: float = 0.0
    """Per input image for token-metered APIs. Zero for flat-price hosts."""

    def __post_init__(self) -> None:
        has_flat = self.flat_usd is not None
        has_tiered = self.tiered_usd is not None
        if has_flat == has_tiered:  # both or neither
            raise ValueError("PricingModel needs exactly one of flat_usd, tiered_usd")


#: The fit multiplier for a task with no explicit prior in a profile's
#: `capability_priors` — neither a good nor a bad guess, just "no vendor claim
#: either way", so it neither boosts nor discounts `quality_prior`.
NEUTRAL_FIT: Final = 1.0


@dataclass(frozen=True, slots=True)
class ModelProfile:
    """One routable `(provider, model)` pair.

    `route_key` is `f"{provider}:{model_id}"` and is the dict key
    `registry.get_available_providers` and `model_router.rank` both index
    by — a provider family (e.g. "replicate") can host several models, so the
    provider name alone is not a unique adapter instance.
    """

    route_key: str
    provider: str
    """Short family name — what `Edit.provider` records. Matches the
    concrete adapter's own `.name`."""
    model_id: str
    """The vendor's real model identifier — what `Edit.provider_model`
    records. Never a marketing name; whatever string actually gets sent
    on the wire or logged."""
    pricing: PricingModel
    quality_prior: int
    """1 (cheapest/weakest) to 5 (flagship). Ordinal only, task-agnostic —
    see `capability_priors` for the task-specific adjustment, and the module
    docstring for why neither is a benchmark."""
    max_image_size: ImageSize
    """The largest `ImageSize` this model is confirmed to produce — see
    `meets_min_size`. Where the model's own schema has no resolution
    parameter at all (several of the Replicate models in this catalog), this
    is set conservatively rather than assumed to scale with the others; see
    each entry's `notes`."""
    capability_priors: Mapping[TaskHint, float] = field(default_factory=dict)
    """Per-`TaskHint` fit multiplier. Above `NEUTRAL_FIT` (1.0) means this
    vendor specifically markets the model for that kind of edit; below means
    an explicit weakness (e.g. a model with no text-rendering claim, scored
    down for `TEXT_IN_IMAGE` rather than left neutral). A task absent from
    this mapping gets `NEUTRAL_FIT`, not zero — an unlisted task is "no
    claim either way", not "known to be bad at this."""
    max_input_images: int = 1
    """How many image slots this model actually accepts, source included.

    1 — the conservative default — means "one image, no second slot", which
    is what `openai.py` and the `image_field` Replicate models are. Those
    already degrade a MASKED edit by describing the region in the prompt
    instead (`build_prompt(..., include_reference_image=False)`), but there
    is no equivalent for a user-supplied REFERENCE PHOTOGRAPH: you cannot
    write a picture into a sentence. So this is a routing gate, not a
    degradation — `model_router._eligible` drops a row whose slots the
    request would overflow. Raise a number here only against a model whose
    multi-image input is actually confirmed, per this file's own rule about
    unverified claims."""
    verified: bool = True
    """False marks a row whose price or wire schema rests on evidence ADR-004
    itself flagged as weak (stale, unconfirmed, or inferred rather than
    fetched live) — see each such row's `notes`. `model_router.rank` excludes
    `verified=False` rows unless `Settings.router_allow_unverified_models` is
    explicitly set, so an unconfirmed number never silently becomes a
    production routing fact."""
    complexity_priors: Mapping[IntentComplexity, float] = field(default_factory=dict)
    """Fit multiplier for simple/standard/complex requests."""
    notes: str = ""
    """One line: why this quality_prior / these priors / this max_image_size,
    and the ADR-004 pricing row it corresponds to. Kept here rather than only
    in the ADR so a reader of this file does not have to cross-reference to
    see the reasoning."""

    def __post_init__(self) -> None:
        expected_key = f"{self.provider}:{self.model_id}"
        if self.route_key != expected_key:
            raise ValueError(f"route_key {self.route_key!r} != {expected_key!r}")

    def cost_usd(self, image_size: ImageSize, *, has_mask: bool) -> float:
        if self.pricing.flat_usd is not None:
            return self.pricing.flat_usd
        assert self.pricing.tiered_usd is not None
        input_images = 2 if has_mask else 1
        return self.pricing.tiered_usd[image_size] + self.pricing.input_image_usd * input_images

    def task_fit_prior(self, task: TaskHint) -> float:
        return self.capability_priors.get(task, NEUTRAL_FIT)

    def complexity_fit_prior(self, complexity: IntentComplexity) -> float:
        return self.complexity_priors.get(complexity, NEUTRAL_FIT)


#: The router's candidate set. Every row here needs its provider's settings
#: (API key) present before `registry.get_available_providers` will actually
#: construct and register it — an empty `.env` still routes to exactly
#: `gemini:{settings.gemini_model}`, today's only behaviour, unchanged.
CATALOG: Final[tuple[ModelProfile, ...]] = (
    ModelProfile(
        route_key="gemini:gemini-3.1-flash-image",
        max_input_images=6,
        provider="gemini",
        model_id="gemini-3.1-flash-image",
        pricing=PricingModel(
            tiered_usd={"512px": 0.045, "1K": 0.067, "2K": 0.101, "4K": 0.151},
            input_image_usd=0.00028,
        ),
        quality_prior=4,
        max_image_size="4K",
        capability_priors={
            TaskHint.GENERAL_EDIT: 1.2,
            TaskHint.BACKGROUND: 1.2,
            TaskHint.REMOVE_OBJECT: 1.1,
            TaskHint.STYLE_OR_COLOR: 1.2,
            TaskHint.PORTRAIT: 1.3,
            TaskHint.TEXT_IN_IMAGE: 1.1,
        },
        complexity_priors={
            IntentComplexity.SIMPLE: 1.2,
            IntentComplexity.STANDARD: 1.2,
            IntentComplexity.COMPLEX: 0.95,
        },
        notes=(
            "PhotoPilot's ADR-002 default ('Nano Banana 2'). General-purpose flagship, "
            "priored up on everything except text-in-image, where OpenAI and Qwen are the "
            "vendors that specifically market text rendering. ADR-004 pricing row: "
            "$0.067/1K, $0.101/2K, $0.151/4K, confirmed direct and Replicate-identical. "
            "4K confirmed directly on the Gemini pricing page."
        ),
    ),
    ModelProfile(
        route_key="gemini:gemini-3-pro-image",
        max_input_images=6,
        provider="gemini",
        model_id="gemini-3-pro-image",
        pricing=PricingModel(
            tiered_usd={"512px": 0.134, "1K": 0.134, "2K": 0.134, "4K": 0.24},
            input_image_usd=0.00112,
        ),
        quality_prior=5,
        max_image_size="4K",
        capability_priors={
            TaskHint.GENERAL_EDIT: 1.2,
            TaskHint.BACKGROUND: 1.2,
            TaskHint.REMOVE_OBJECT: 1.2,
            TaskHint.STYLE_OR_COLOR: 1.3,
            TaskHint.PORTRAIT: 1.3,
            TaskHint.TEXT_IN_IMAGE: 1.5,
        },
        complexity_priors={
            IntentComplexity.SIMPLE: 0.65,
            IntentComplexity.STANDARD: 1.0,
            IntentComplexity.COMPLEX: 1.5,
        },
        notes=(
            "Nano Banana Pro. Google positions it for the most complex visual tasks, "
            "professional asset production, precise text, brand consistency and creative "
            "control. Direct Gemini standard pricing verified 2026-09-18: $0.134/1K-2K "
            "and $0.24/4K; the same Gemini key unlocks it."
        ),
    ),
    ModelProfile(
        route_key="gemini:gemini-3.1-flash-lite-image",
        max_input_images=6,
        provider="gemini",
        model_id="gemini-3.1-flash-lite-image",
        pricing=PricingModel(
            tiered_usd={"512px": 0.0336, "1K": 0.0336, "2K": 0.0336, "4K": 0.0336},
            input_image_usd=0.00014,
        ),
        quality_prior=2,
        max_image_size="1K",
        complexity_priors={
            IntentComplexity.SIMPLE: 1.5,
            IntentComplexity.STANDARD: 0.8,
            IntentComplexity.COMPLEX: 0.5,
        },
        notes=(
            "Google's 'lite' tier of the same family — cheaper, and per the ADR-004 "
            "research this model only confirmed 1K output. Standard synchronous pricing "
            "is $0.0336; the prior $0.0168 figure was the batch rate and is not used by "
            "PhotoPilot's interactive endpoint. max_image_size=1K reflects "
            "that directly (the 2K/4K rows in `tiered_usd` above exist only so `cost_usd` "
            "has an entry to read if this profile is ever queried at those sizes — "
            "meets_min_size already excludes it from a request needing more than 1K, so "
            "those entries are never actually charged). No task-specific priors: the same "
            "general-purpose family, just the smaller tier, and `quality_prior` alone "
            "already discounts it relative to the flagship."
        ),
    ),
    ModelProfile(
        route_key="replicate:p-image-edit",
        max_input_images=4,
        provider="replicate",
        model_id="p-image-edit",
        pricing=PricingModel(flat_usd=0.01),
        quality_prior=2,
        max_image_size="1K",
        capability_priors={
            TaskHint.GENERAL_EDIT: 1.1,
            TaskHint.STYLE_OR_COLOR: 1.1,
            TaskHint.TEXT_IN_IMAGE: 1.2,
        },
        complexity_priors={
            IntentComplexity.SIMPLE: 1.5,
            IntentComplexity.STANDARD: 0.8,
            IntentComplexity.COMPLEX: 0.5,
        },
        notes=(
            "Replicate's cheapest current purpose-built editor found in the 2026-09-18 "
            "review: $0.01/output, sub-second, multi-image input. Its published schema "
            "does not promise a 2K/4K output, so it is conservatively capped at 1K and "
            "cannot silently win PhotoPilot's current 2K/4K tiers."
        ),
    ),
    ModelProfile(
        route_key="replicate:flux-kontext-pro",
        provider="replicate",
        model_id="flux-kontext-pro",
        pricing=PricingModel(flat_usd=0.04),
        quality_prior=4,
        # The verified input schema (ADR-004 research) has `prompt`,
        # `input_image`, `aspect_ratio`, `output_format`, `safety_tolerance`,
        # `prompt_upsampling` — no resolution/size parameter at all. Rather
        # than assume it scales to 2K/4K the way Gemini and Seedream do, this
        # is deliberately conservative until a live response's actual pixel
        # dimensions are measured.
        max_image_size="1K",
        capability_priors={
            TaskHint.GENERAL_EDIT: 1.2,
            TaskHint.STYLE_OR_COLOR: 1.3,
            TaskHint.REMOVE_OBJECT: 1.3,
            TaskHint.TEXT_IN_IMAGE: 0.8,
        },
        notes=(
            "Black Forest Labs markets FLUX.1 Kontext specifically for precise "
            "in-context/instruction-following edits, priored up for targeted object/style "
            "changes. ADR-004 pricing row: $0.04/image, confirmed direct and "
            "Replicate-identical. max_image_size is conservative — see the code comment "
            "above; the schema has no resolution parameter to confirm a higher tier from."
        ),
    ),
    ModelProfile(
        route_key="replicate:flux-kontext-max",
        provider="replicate",
        model_id="flux-kontext-max",
        pricing=PricingModel(flat_usd=0.08),
        quality_prior=5,
        max_image_size="1K",  # same schema as flux-kontext-pro — see that entry's note
        capability_priors={
            TaskHint.GENERAL_EDIT: 1.2,
            TaskHint.STYLE_OR_COLOR: 1.3,
            TaskHint.REMOVE_OBJECT: 1.3,
            TaskHint.TEXT_IN_IMAGE: 0.8,
        },
        notes=(
            "BFL's 'max' tier of the same family (2x the 'pro' price, same input schema). "
            "ADR-004 pricing row: $0.08/image, confirmed direct and Replicate-identical."
        ),
    ),
    ModelProfile(
        route_key="replicate:seedream-4",
        max_input_images=4,
        provider="replicate",
        model_id="seedream-4",
        pricing=PricingModel(flat_usd=0.03),
        quality_prior=3,
        # Verified schema has an explicit `size` enum: 1K/2K/4K/custom.
        max_image_size="4K",
        capability_priors={
            TaskHint.BACKGROUND: 1.3,
            TaskHint.PORTRAIT: 1.3,
            TaskHint.GENERAL_EDIT: 1.1,
        },
        notes=(
            "ByteDance markets Seedream for photorealistic portrait and background work, "
            "priored up on both. ADR-004 pricing row: $0.03/image, confirmed direct "
            "(BytePlus ModelArk) and Replicate-identical. 4K confirmed directly from the "
            "model's own `size` input enum."
        ),
    ),
    ModelProfile(
        route_key="replicate:seedream-4.5",
        max_input_images=4,
        provider="replicate",
        model_id="seedream-4.5",
        pricing=PricingModel(flat_usd=0.04),
        quality_prior=4,
        max_image_size="4K",  # schema reverified live on Replicate — see notes below
        capability_priors={
            TaskHint.BACKGROUND: 1.3,
            TaskHint.PORTRAIT: 1.3,
            TaskHint.GENERAL_EDIT: 1.1,
        },
        notes=(
            "Newer tier of the same family. Price confirmed independently (BytePlus "
            "ModelArk's own docs plus a second corroborating source) — $0.04/image, "
            "direct and Replicate-identical. The 4K/image_input schema, originally only "
            "assumed to match seedream-4's, was reverified live on Replicate on "
            "2026-09-18."
        ),
    ),
    ModelProfile(
        route_key="replicate:qwen-image-edit",
        provider="replicate",
        model_id="qwen-image-edit",
        pricing=PricingModel(flat_usd=0.03),
        quality_prior=3,
        # Verified schema has `prompt`, `image`, `seed`, `go_fast`,
        # `aspect_ratio`, `output_format`, `output_quality`,
        # `disable_safety_checker` — no size/resolution field.
        max_image_size="1K",
        capability_priors={TaskHint.TEXT_IN_IMAGE: 1.4},
        verified=False,
        notes=(
            "Alibaba markets Qwen Image Edit's text-rendering/editing accuracy "
            "specifically, priored up for that task only. ADR-004 pricing row: "
            "Replicate at $0.03/image is the cheaper side of the direct-vs-Replicate "
            "comparison there, but that Replicate figure traces to an ~Aug/Sep 2025 "
            "source and was NOT reverified live. `verified=False` until that price is "
            "re-checked against the live model page."
        ),
    ),
    ModelProfile(
        route_key="replicate:grok-imagine-image-2",
        provider="replicate",
        model_id="grok-imagine-image-2",
        pricing=PricingModel(flat_usd=0.05),
        quality_prior=3,
        # Verified schema has an explicit `resolution` enum: 1k/2k.
        max_image_size="2K",
        notes=(
            "xAI's model; no vendor-stated specialisation found during ADR-004 research, "
            "so it carries no task-specific priors — every task scores it at "
            "quality_prior alone. ADR-004 pricing row: Replicate's flat $0.05 undercuts "
            "xAI's own direct 2K/Medium price of $0.09 — confirmed live on both sides on "
            "2026-09-10, the strongest 'Replicate cheaper' evidence in the ADR."
        ),
    ),
    ModelProfile(
        route_key="openai:gpt-image-1.5-medium",
        provider="openai",
        model_id="gpt-image-1.5-medium",
        pricing=PricingModel(flat_usd=0.034),
        quality_prior=3,
        # OpenAI's largest documented dimension for this model is 1536px on
        # the long edge — well short of Gemini's 4032px "4K" tier, so this is
        # labelled 1K rather than assumed equivalent to a Gemini size name.
        max_image_size="1K",
        capability_priors={TaskHint.TEXT_IN_IMAGE: 1.4},
        notes=(
            "OpenAI's images models are well known for accurate in-image text rendering, "
            "priored up for that task. ADR-004 pricing row: $0.034/image direct (square) "
            "vs $0.05 on Replicate — direct is clearly cheaper here, so this profile "
            "should only ever resolve through the `openai` adapter, never a Replicate "
            "wrapper."
        ),
    ),
    ModelProfile(
        route_key="openai:gpt-image-1.5-high",
        provider="openai",
        model_id="gpt-image-1.5-high",
        pricing=PricingModel(flat_usd=0.133),
        quality_prior=5,
        max_image_size="1K",  # see gpt-image-1.5-medium's note
        capability_priors={TaskHint.TEXT_IN_IMAGE: 1.4},
        notes=(
            "Same model, OpenAI's 'high' quality tier. ADR-004 pricing row: $0.133/image "
            "direct (square), essentially tied with Replicate's $0.136 — this is the one "
            "GPT Image 1.5 tier where the direct-vs-Replicate gap is a rounding error."
        ),
    ),
)

CATALOG_BY_ROUTE_KEY: Final[dict[str, ModelProfile]] = {p.route_key: p for p in CATALOG}
