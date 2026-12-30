"""The template vocabulary and its rules, for the admin API (plan/19).

This is a Python copy of the app's own rules — `mobile/src/domain/templateInputs.ts`
and the sentence functions in `mobile/src/domain/templates.ts` — so the admin
page can refuse a template the app would refuse, and accept one the app will
render. It must not drift: `shared/template-spec-cases.json` is generated from
the app's code, and `tests/test_template_spec.py` runs these functions over every
case in it (all 24 shipped templates included) and compares the answers exactly,
including the wording and order of each problem.

Template data is JSON all the way down, so everything here works on plain
dicts and lists. Strings are cut by Python code point, where the app cuts by
UTF-16 unit; they differ only for characters outside the Basic Multilingual
Plane (some emoji), and only in where a too-long item is trimmed.
"""

from __future__ import annotations

import re
from typing import Any

LIST_SEPARATOR = "\n"
#: Which attachment slot each image role means: the user's photo, the template's
#: reference picture, and (couple templates) the second person's photo.
IMAGE_SLOT = {"photo": 1, "ref": 2, "partner": 3}
DEFAULT_TEXT_MAX = 80
DEFAULT_ITEM_MAX = 40
#: The server rejects a longer prompt (`schemas.EditCreate.prompt`).
MAX_PROMPT_LENGTH = 5000
#: What apps without "longprompt@1" can send: a template whose worst case goes
#: past this (less the margin) must declare that capability, which hides it
#: from those apps.
LEGACY_PROMPT_LENGTH = 1000
PROMPT_MARGIN = 50
CAPABILITIES = (
    "blank@1",
    "list@1",
    "optional@1",
    "choice@1",
    "hashtag@1",
    "longprompt@1",
    "partner@1",
)
TRANSFORMS = ("none", "hashtag", "lowercase", "uppercase")
LIST_JOINS = (", ", " ", " and ")
SEGMENT_KINDS = ("text", "image", "blank", "list", "optional")
INPUT_KINDS = ("text", "list", "choice")

_HASHTAG_JUNK = re.compile(r"[\s#.,;:!?'\"()\[\]{}<>@$%^&*+=|\\/~`-]+")

Json = dict[str, Any]


def vocabulary() -> Json:
    """What a template can say, as data — for the admin page to build its
    editor from, instead of hard-coding the same lists a second time."""
    return {
        "schemaVersion": 1,
        "capabilities": list(CAPABILITIES),
        "limits": {
            "textMax": DEFAULT_TEXT_MAX,
            "itemMax": DEFAULT_ITEM_MAX,
            "promptMax": MAX_PROMPT_LENGTH,
            "legacyPromptMax": LEGACY_PROMPT_LENGTH,
            "promptMargin": PROMPT_MARGIN,
            "maxImages": 3,
        },
        "segments": [
            {"kind": "text", "fields": ["text"], "help": "Fixed words in the sentence."},
            {
                "kind": "image",
                "fields": ["role"],
                "roles": ["photo", "ref", "partner"],
                "help": "A picture in the sentence: the person's photo or the reference.",
            },
            {
                "kind": "blank",
                "fields": ["key", "placeholder", "defaultValue"],
                "help": "One editable word or phrase. Its `key` links it to an input.",
            },
            {
                "kind": "list",
                "fields": ["key", "placeholder"],
                "help": "The items of a list input, joined as that input says.",
            },
            {
                "kind": "optional",
                "fields": ["key", "segments"],
                "children": ["text", "blank", "list"],
                "help": "A fragment that appears only when the input named by `key` has a value.",
            },
        ],
        "inputs": [
            {
                "kind": "text",
                "requires": "blank@1",
                "fields": {
                    "key": "string",
                    "label": "string?",
                    "placeholder": "string?",
                    "default": "string?",
                    "required": "boolean",
                    "maxLength": f"integer 1..{DEFAULT_TEXT_MAX}?",
                    "multiline": "boolean?",
                    "examples": "string[]?",
                    "transform": list(TRANSFORMS),
                },
            },
            {
                "kind": "list",
                "requires": "list@1",
                "fields": {
                    "key": "string",
                    "label": "string?",
                    "itemLabel": "string?",
                    "placeholder": "string?",
                    "required": "boolean",
                    "min": "integer >=1 (default 1)",
                    "max": "integer >=1",
                    "itemMaxLength": f"integer >=1 (default {DEFAULT_ITEM_MAX})",
                    "itemTransform": list(TRANSFORMS),
                    "suggestions": "string[]?",
                    "join": list(LIST_JOINS),
                },
            },
            {
                "kind": "choice",
                "requires": "choice@1",
                "fields": {
                    "key": "string",
                    "label": "string?",
                    "options": "{value,label}[] (at least 2)",
                    "default": "an option value?",
                    "required": "boolean",
                },
            },
        ],
        "emptyFieldRules": [
            {
                "required": True,
                "default": None,
                "whenEmpty": "Generate stays off until it has a value",
            },
            {"required": False, "default": "set", "whenEmpty": "the default is sent"},
            {
                "required": False,
                "default": None,
                "whenEmpty": "the field is left out of the prompt",
            },
        ],
    }


# ------------------------------------------------------------------ helpers


def _is_int(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, float) and value.is_integer()


def normalize_hashtag(raw: str) -> str:
    word = _HASHTAG_JUNK.sub("", raw)
    return f"#{word}" if word else ""


def apply_transform(transform: str | None, value: str) -> str:
    if transform == "hashtag":
        return normalize_hashtag(value)
    if transform == "lowercase":
        return value.lower()
    if transform == "uppercase":
        return value.upper()
    return value


def label_from_placeholder(placeholder: str) -> str:
    return re.sub(r"^(your|an?|the)\s+", "", placeholder, flags=re.IGNORECASE).upper()


def input_for(inputs: list[Json] | None, key: str) -> Json | None:
    for item in inputs or []:
        if item.get("key") == key:
            return item
    return None


def raw_items(raw: str) -> list[str]:
    return [] if raw == "" else raw.split(LIST_SEPARATOR)


def join_items(items: list[str]) -> str:
    return LIST_SEPARATOR.join(items)


def clean_list(raw: str, spec: Json) -> list[str]:
    item_max = spec.get("itemMaxLength", DEFAULT_ITEM_MAX)
    seen: set[str] = set()
    out: list[str] = []
    for item in raw_items(raw):
        value = apply_transform(spec.get("itemTransform"), item.strip())[:item_max]
        ident = value.lower()
        if not value or ident in seen:
            continue
        seen.add(ident)
        out.append(value)
        if len(out) >= spec["max"]:
            break
    return out


def _valid_choice(spec: Json, raw: str) -> str | None:
    return raw if any(o.get("value") == raw for o in spec["options"]) else None


def resolve_value(
    key: str, values: dict[str, str], inputs: list[Json] | None, fallback_default: str = ""
) -> str:
    """The text a key contributes to the prompt, or '' for "leave it out"."""
    raw = values.get(key, "")
    spec = input_for(inputs, key)
    if spec is None:
        return raw.strip() or fallback_default
    kind = spec.get("kind")
    if kind == "text":
        typed = apply_transform(spec.get("transform"), raw.strip())[
            : spec.get("maxLength", DEFAULT_TEXT_MAX)
        ]
        default = spec.get("default")
        return str(typed or (default if default is not None else fallback_default))
    if kind == "list":
        return str(spec.get("join", ", ")).join(clean_list(raw, spec))
    choice = _valid_choice(spec, raw)
    if choice is not None:
        return choice
    default = spec.get("default")
    return default if default is not None else ""


# ----------------------------------------------------------------- sentence


def compose_text(
    segments: list[Json], values: dict[str, str], inputs: list[Json] | None = None
) -> str:
    """The sentence as plain text: images as their `@Photo N` mention, fields as
    their values. Mirrors `composeText` in the app."""
    parts: list[str] = []
    for seg in segments:
        kind = seg.get("kind")
        if kind == "text":
            parts.append(seg["text"])
        elif kind == "image":
            parts.append(f"@Photo {IMAGE_SLOT[seg['role']]}")
        elif kind == "optional":
            if resolve_value(seg["key"], values, inputs):
                parts.append(compose_text(seg["segments"], values, inputs))
        else:
            spec = input_for(inputs, seg["key"])
            if kind == "blank" and spec is None:
                typed = str(values.get(seg["key"], seg["defaultValue"])).strip()
                parts.append(typed if typed else f"[{seg['placeholder']}]")
                continue
            value = resolve_value(
                seg["key"], values, inputs, seg["defaultValue"] if kind == "blank" else ""
            )
            if value:
                parts.append(value)
            else:
                parts.append(
                    ""
                    if spec is not None and not spec.get("required")
                    else f"[{seg['placeholder']}]"
                )
    return "".join(parts)


def leaf_segments(segments: list[Json]) -> list[Json]:
    out: list[Json] = []
    for seg in segments:
        if seg.get("kind") in ("blank", "list"):
            out.append(seg)
        elif seg.get("kind") == "optional":
            out.extend(leaf_segments(seg.get("segments", [])))
    return out


def _legacy_input(blank: Json) -> Json:
    default = blank["defaultValue"]
    spec: Json = {
        "kind": "text",
        "key": blank["key"],
        "label": label_from_placeholder(blank["placeholder"]),
        "placeholder": blank["placeholder"],
        "required": default == "",
        "maxLength": DEFAULT_TEXT_MAX,
    }
    if default:
        spec["default"] = default
    return spec


def _list_fallback(seg: Json, inputs: list[Json] | None) -> Json:
    declared = input_for(inputs, seg["key"])
    if declared is not None and declared.get("kind") == "list":
        return declared
    return {
        "kind": "list",
        "key": seg["key"],
        "label": label_from_placeholder(seg["placeholder"]),
        "required": False,
        "max": 8,
    }


def fields_of(segments: list[Json], inputs: list[Json] | None = None) -> list[Json]:
    out: list[Json] = []
    seen: set[str] = set()
    for seg in leaf_segments(segments):
        if seg["key"] in seen:
            continue
        seen.add(seg["key"])
        declared = input_for(inputs, seg["key"])
        if seg["kind"] == "list":
            out.append({"key": seg["key"], "input": _list_fallback(seg, inputs), "legacy": False})
        elif declared is not None:
            out.append({"key": seg["key"], "input": declared, "legacy": False})
        else:
            out.append({"key": seg["key"], "input": _legacy_input(seg), "legacy": True})
    for spec in inputs or []:
        if spec["key"] not in seen:
            out.append({"key": spec["key"], "input": spec, "legacy": False})
    return out


# --------------------------------------------------------------- the checks


def capabilities_used_by(spec: Json) -> list[str]:
    used: list[str] = ["blank@1"]

    def add(cap: str) -> None:
        if cap not in used:
            used.append(cap)

    def walk(segments: list[Json]) -> None:
        for seg in segments:
            if seg.get("kind") == "image" and seg.get("role") == "partner":
                add("partner@1")
            if seg.get("kind") == "list":
                add("list@1")
            if seg.get("kind") == "optional":
                add("optional@1")
                walk(seg.get("segments", []))

    for idea in spec["ideas"]:
        walk(idea["segments"])
    for item in spec.get("inputs") or []:
        kind = item.get("kind")
        if kind == "choice":
            add("choice@1")
        if kind == "list":
            add("list@1")
            if item.get("itemTransform") == "hashtag":
                add("hashtag@1")
        if kind == "text" and item.get("transform") == "hashtag":
            add("hashtag@1")
    if worst_case_prompt_length(spec) > LEGACY_PROMPT_LENGTH - PROMPT_MARGIN:
        add("longprompt@1")
    return used


def missing_capabilities(requires: list[str] | None) -> list[str]:
    return [r for r in requires or [] if r not in CAPABILITIES]


def worst_case_prompt_length(spec: Json) -> int:
    worst = 0
    for idea in spec["ideas"]:
        values: dict[str, str] = {}
        for field in fields_of(idea["segments"], spec.get("inputs")):
            item = field["input"]
            if item["kind"] == "text":
                values[field["key"]] = "x" * item.get("maxLength", DEFAULT_TEXT_MAX)
            elif item["kind"] == "list":
                item_max = item.get("itemMaxLength", DEFAULT_ITEM_MAX)
                items = [str(n).ljust(item_max, "x")[:item_max] for n in range(int(item["max"]))]
                values[field["key"]] = join_items(items)
            else:
                longest = ""
                for option in item["options"]:
                    if len(option["value"]) > len(longest):
                        longest = option["value"]
                values[field["key"]] = longest
        worst = max(worst, len(compose_text(idea["segments"], values, spec.get("inputs"))))
    return worst


def validate_template_spec(spec: Json, requires: list[str] | None = None) -> list[str]:
    """Everything wrong with a template's sentence and inputs, in the app's own
    words and order. Empty means the app will accept it."""
    problems: list[str] = []
    inputs: list[Json] = spec.get("inputs") or []
    keys: set[str] = set()
    for item in inputs:
        key = item.get("key", "")
        if not key:
            problems.append("an input has no key")
        if key in keys:
            problems.append(f'duplicate input key "{key}"')
        keys.add(key)
        kind = item.get("kind")
        if kind == "text":
            max_len = item.get("maxLength", DEFAULT_TEXT_MAX)
            if not _is_int(max_len) or max_len < 1 or max_len > DEFAULT_TEXT_MAX:
                problems.append(f'"{key}": maxLength must be 1..{DEFAULT_TEXT_MAX}')
            if item.get("required") and item.get("default") is not None:
                problems.append(f'"{key}": a required text input cannot have a default')
            default = item.get("default")
            if default is not None and len(default) > max_len:
                problems.append(f'"{key}": default is longer than maxLength')
        elif kind == "list":
            low = item.get("min", 1)
            high = item.get("max")
            if high is None or not _is_int(high) or high < 1:
                problems.append(f'"{key}": max must be at least 1')
            if low < 1 or (_is_int(high) and low > high):
                problems.append(f'"{key}": min must be 1..max')
            item_max = item.get("itemMaxLength", DEFAULT_ITEM_MAX)
            if not _is_int(item_max) or item_max < 1:
                problems.append(f'"{key}": itemMaxLength must be at least 1')
        else:
            options = item.get("options") or []
            if len(options) < 2:
                problems.append(f'"{key}": a choice needs at least two options')
            values = [o.get("value") for o in options]
            if len(set(values)) != len(values):
                problems.append(f'"{key}": duplicate option values')
            default = item.get("default")
            if default is not None and default not in values:
                problems.append(f'"{key}": default is not one of the options')
    used: set[str] = set()
    for n, idea in enumerate(spec["ideas"]):
        here = f"idea {n + 1}"
        for seg in leaf_segments(idea["segments"]):
            used.add(seg["key"])
            declared = input_for(inputs, seg["key"])
            if seg["kind"] == "list" and declared is not None and declared.get("kind") != "list":
                problems.append(
                    f'{here}: "{seg["key"]}" is a list segment but a {declared.get("kind")} input'
                )
            if seg["kind"] == "blank" and declared is not None and declared.get("kind") == "list":
                problems.append(f'{here}: "{seg["key"]}" is a blank but a list input')
        for seg in idea["segments"]:
            if seg.get("kind") != "optional":
                continue
            if input_for(inputs, seg["key"]) is None:
                problems.append(
                    f'{here}: optional fragment is gated on "{seg["key"]}", which no input declares'
                )
            for child in seg.get("segments", []):
                if child.get("kind") in ("image", "optional"):
                    problems.append(
                        f"{here}: an optional fragment may hold only text, blanks and lists"
                    )
    for item in inputs:
        if item.get("key") not in used:
            problems.append(f'input "{item.get("key")}" is not used by any idea\'s sentence')
    if requires is not None:
        declared_caps = set(requires)
        for cap in capabilities_used_by(spec):
            if cap != "blank@1" and cap not in declared_caps:
                problems.append(f'requires must include "{cap}"')
    uses_partner = any(
        seg.get("kind") == "image" and seg.get("role") == "partner"
        for idea in spec["ideas"]
        for seg in idea["segments"]
    )
    couple = spec.get("referenceRole") == "couple"
    if uses_partner and not couple:
        problems.append('a template with a partner photo must set referenceRole "couple"')
    if couple and not uses_partner:
        problems.append('referenceRole "couple" needs a partner photo in the sentence')
    length = worst_case_prompt_length(spec)
    if length > MAX_PROMPT_LENGTH - PROMPT_MARGIN:
        problems.append(
            f"worst-case prompt is {length} characters; the server limit is {MAX_PROMPT_LENGTH} "
            f"(keep a {PROMPT_MARGIN} character margin)"
        )
    return problems
