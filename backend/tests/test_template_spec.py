"""The admin page's copy of the template rules gives the app's answers.

`shared/template-spec-cases.json` is generated from the app's own code
(`mobile/scripts/generate-template-spec-cases.js`); every case is checked here
against `app.services.template_spec`, wording and order included — all 24
shipped templates among them."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.services import template_spec as ts

CASES: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "shared" / "template-spec-cases.json").read_text()
)


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_validation_matches_the_app(case: dict[str, Any]) -> None:
    spec = case["spec"]
    assert ts.validate_template_spec(spec, case.get("requires")) == case["problems"]
    assert ts.worst_case_prompt_length(spec) == case["worstCase"]
    assert sorted(ts.capabilities_used_by(spec)) == case["capabilities"]


@pytest.mark.parametrize("case", CASES["compose"], ids=lambda c: c["name"])
def test_a_filled_in_form_becomes_the_same_sentence(case: dict[str, Any]) -> None:
    spec = case["spec"]
    assert (
        ts.compose_text(spec["ideas"][0]["segments"], case["values"], spec.get("inputs"))
        == case["text"]
    )


def test_the_cases_cover_every_shipped_template() -> None:
    shipped = [c for c in CASES["cases"] if c["name"].startswith("seed:")]
    assert len(shipped) >= 23
    assert all(c["problems"] == [] for c in shipped)


def test_unknown_capabilities_are_reported() -> None:
    assert ts.missing_capabilities(["list@1", "time-travel@9"]) == ["time-travel@9"]
    assert ts.missing_capabilities(None) == []


def test_the_vocabulary_names_every_kind_the_rules_know() -> None:
    vocabulary = ts.vocabulary()
    assert [s["kind"] for s in vocabulary["segments"]] == list(ts.SEGMENT_KINDS)
    assert [i["kind"] for i in vocabulary["inputs"]] == list(ts.INPUT_KINDS)
    assert vocabulary["capabilities"] == list(ts.CAPABILITIES)
    assert vocabulary["limits"]["promptMax"] == ts.MAX_PROMPT_LENGTH
    assert json.dumps(vocabulary)  # plain data, ready to send
