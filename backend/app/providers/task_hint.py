"""A heuristic guess at what kind of edit this is, for routing only.

[ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md)
flags that `task` does not exist anywhere on PhotoPilot's wire — the client
sends only `user_intent`, documented in `base.py` as "the user's sentence,
verbatim, never pre-processed." This module does not change that: it reads a
*copy* of the sentence to bucket it into a coarse `TaskHint` for the router,
and the request object handed to whichever provider gets chosen still carries
the original string untouched. Nothing here rewrites, truncates, or blocks a
request — a failed classification just falls back to `GENERAL_EDIT`, which
`catalog.py` gives every general-purpose model.

**This is a keyword heuristic, not a trained classifier, and it has not been
evaluated against real traffic.** Treat it exactly the way ADR-002 treats the
brush's reference-image strategy: a plausible mechanism that needs its own
validation gate (a labelled sample of real prompts, checked against what a
human would call the task) before its picks are trusted for anything beyond a
soft nudge in cost/quality routing. It must never gate whether a request is
allowed to proceed — only which already-eligible model looks like the better
fit.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.providers.catalog import IntentComplexity, TaskHint


@dataclass(frozen=True, slots=True)
class IntentAnalysis:
    task_hint: TaskHint
    complexity: IntentComplexity
    complexity_score: int
    reasons: tuple[str, ...]


#: Ordered so a prompt matching more than one bucket resolves to the first
#: (most specific) match — "remove the background and add a person" hits
#: BACKGROUND before the generic fallthrough. Each list is deliberately short:
#: a long keyword list invites false positives, and a wrong hint only ever
#: costs a routing nudge, never a correctness failure, so it is not worth
#: chasing recall here.
_KEYWORDS: tuple[tuple[TaskHint, tuple[str, ...]], ...] = (
    (
        TaskHint.TEXT_IN_IMAGE,
        ("text", "caption", "watermark", "logo", "sign", "label", "typography"),
    ),
    (
        TaskHint.BACKGROUND,
        ("background", "backdrop", "sky", "scenery", "setting"),
    ),
    (
        TaskHint.REMOVE_OBJECT,
        ("remove", "erase", "delete", "get rid of", "clean up", "take out"),
    ),
    (
        TaskHint.PORTRAIT,
        ("face", "portrait", "skin", "hair", "smile", "wrinkle", "teeth"),
    ),
    (
        TaskHint.STYLE_OR_COLOR,
        (
            "color",
            "colour",
            "style",
            "filter",
            "vibe",
            "mood",
            "tone",
            "golden hour",
            "black and white",
            "vintage",
            "cinematic",
        ),
    ),
)

_PRECISION_PHRASES = (
    "exactly",
    "precise",
    "preserve",
    "unchanged",
    "same person",
    "same face",
    "consistent",
    "match the",
    "without changing",
)
_COMPOSITION_PHRASES = (
    "combine",
    "blend",
    "recompose",
    "change the angle",
    "different camera",
    "infographic",
    "diagram",
    "product mockup",
    "brand",
)
_CLAUSE_RE = re.compile(r"(?:,|;|\b(?:and|then|while|but also)\b)", re.IGNORECASE)


def classify_task(user_intent: str) -> TaskHint:
    """Best-effort bucket for `user_intent`. Read-only: never mutates or
    truncates the string it inspects, and never raises — an intent this
    function cannot classify is exactly as valid a request as one it can, so
    it resolves to `GENERAL_EDIT` rather than failing the routing decision."""
    lowered = user_intent.lower()
    for hint, keywords in _KEYWORDS:
        if any(keyword in lowered for keyword in keywords):
            return hint
    return TaskHint.GENERAL_EDIT


def analyze_intent(user_intent: str, *, has_mask: bool = False) -> IntentAnalysis:
    """Return a deterministic, zero-cost routing analysis.

    The backend intentionally does not make a second LLM call just to decide
    which image model should receive the first call. That would add latency,
    cost, another failure mode, and a privacy boundary before an edit even
    starts. The signals here are inspectable and covered by tests; production
    feedback can later replace their weights without changing the router API.
    """

    lowered = user_intent.lower().strip()
    task = classify_task(user_intent)
    score = 0
    reasons: list[str] = []

    clause_count = len(_CLAUSE_RE.findall(lowered))
    if clause_count >= 2:
        score += 2
        reasons.append("multiple requested changes")
    elif clause_count == 1:
        score += 1
        reasons.append("compound request")

    if len(lowered) >= 160:
        score += 2
        reasons.append("long detailed instruction")
    elif len(lowered) >= 80:
        score += 1
        reasons.append("detailed instruction")

    if any(phrase in lowered for phrase in _PRECISION_PHRASES):
        score += 2
        reasons.append("precision or preservation constraint")

    if any(phrase in lowered for phrase in _COMPOSITION_PHRASES):
        score += 2
        reasons.append("composition or reasoning request")

    if task is TaskHint.TEXT_IN_IMAGE:
        score += 2
        reasons.append("in-image text")

    if has_mask:
        score += 1
        reasons.append("localized masked edit")

    if score >= 4:
        complexity = IntentComplexity.COMPLEX
    elif score >= 2:
        complexity = IntentComplexity.STANDARD
    else:
        complexity = IntentComplexity.SIMPLE

    return IntentAnalysis(
        task_hint=task,
        complexity=complexity,
        complexity_score=score,
        reasons=tuple(reasons) or ("single straightforward change",),
    )
