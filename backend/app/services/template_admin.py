"""Editing the template catalogue from the admin page (plan/19).

The dashboard sends whole templates as JSON; this checks them against the same
rules the app uses (`template_spec`) before anything is written, so a template
the app would refuse can never be saved. Writes replace `catalog.json` in the
bucket under a generation precondition: two operators editing at once get a
clear conflict, never a silent overwrite, and the bucket's versioning keeps
every earlier catalogue to roll back to.

Pictures are content-addressed (`assets/<hash>/<name>`), so an upload never
overwrites anything and a changed picture is simply a new path.
"""

# ruff: noqa: E501
# The operator-facing sentences below are kept on one line each so they can be
# searched for; splitting them would not make them easier to read.

from __future__ import annotations

import hashlib
import io
import json
import re
from datetime import UTC, datetime
from typing import Any, Literal

from PIL import Image, ImageOps, UnidentifiedImageError

from app.services import template_spec as spec_rules
from app.services.templates import (
    ACCEPTED_VERSIONS,
    SCHEMA_VERSION,
    CatalogueConflictError,
    TemplateAdminStore,
    is_safe_asset_path,
)

Json = dict[str, Any]

MAX_STYLES = 600
MAX_EXAMPLES = 5
MAX_CHANGES = 30
MAX_IMAGE_BYTES = 6 * 1024 * 1024
MIN_IMAGE_SIDE = 200
MAX_IMAGE_SIDE = 4096
CARD_WIDTH = 450
CARD_MAX_HEIGHT = 640
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")
KEY_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
HASH_RE = re.compile(r"^[A-Za-z0-9_-]{4,128}$")
COPY_KEYS = ("refTitle", "refSub", "photoTitle", "photoSub", "bothSub", "refNeed")
STYLE_FIELDS = {
    "id",
    "name",
    "description",
    "prompt",
    "creditCost",
    "pro",
    "template",
    "requires",
    "assets",
    "variants",
    "tags",
}
TEMPLATE_FIELDS = {
    "ideas",
    "referenceRole",
    "referenceIsPhoto",
    "generatingStep",
    "copy",
    "examples",
    "inputs",
}
INPUT_FIELDS: dict[str, set[str]] = {
    "text": {
        "kind",
        "key",
        "label",
        "placeholder",
        "default",
        "required",
        "maxLength",
        "multiline",
        "examples",
        "transform",
    },
    "list": {
        "kind",
        "key",
        "label",
        "itemLabel",
        "placeholder",
        "required",
        "min",
        "max",
        "itemMaxLength",
        "itemTransform",
        "suggestions",
        "join",
    },
    "choice": {"kind", "key", "label", "options", "default", "required"},
}
SEGMENT_FIELDS: dict[str, set[str]] = {
    "text": {"kind", "text"},
    "image": {"kind", "role"},
    "blank": {"kind", "key", "placeholder", "defaultValue"},
    "list": {"kind", "key", "placeholder"},
    "optional": {"kind", "key", "segments"},
}


class TemplateAdminError(Exception):
    """Something the operator should be told, with the specific problems."""

    def __init__(self, status_code: int, message: str, problems: list[str] | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.problems = problems or []


# ------------------------------------------------------------- shape checks


def _is_str(value: Any, low: int = 0, high: int = 10_000) -> bool:
    return isinstance(value, str) and low <= len(value) <= high


def _int_in(value: Any, low: int, high: int) -> bool:
    return spec_rules._is_int(value) and low <= value <= high


def _unknown(obj: Json, allowed: set[str], where: str) -> list[str]:
    return [f'{where}: unknown field "{k}"' for k in obj if k not in allowed]


def _segment_problems(seg: Any, where: str, *, inside_optional: bool) -> list[str]:
    if not isinstance(seg, dict) or seg.get("kind") not in spec_rules.SEGMENT_KINDS:
        return [f"{where}: not a known segment (one of {', '.join(spec_rules.SEGMENT_KINDS)})"]
    kind = seg["kind"]
    problems = _unknown(seg, SEGMENT_FIELDS[kind], where)
    if kind == "text" and not _is_str(seg.get("text"), 0, 2000):
        problems.append(f"{where}: text must be a string of at most 2000 characters")
    if kind == "image":
        if inside_optional:
            problems.append(f"{where}: an optional fragment may hold only text, blanks and lists")
        if seg.get("role") not in ("photo", "ref", "partner"):
            problems.append(f'{where}: role must be "photo", "ref" or "partner"')
    if kind in ("blank", "list", "optional") and not (
        _is_str(seg.get("key")) and KEY_RE.match(seg["key"])
    ):
        problems.append(
            f"{where}: key must be letters, digits and underscores, starting with a letter (max 32)"
        )
    if kind in ("blank", "list") and not _is_str(seg.get("placeholder"), 1, 60):
        problems.append(f"{where}: placeholder must be 1-60 characters")
    if kind == "blank" and not _is_str(seg.get("defaultValue"), 0, spec_rules.DEFAULT_TEXT_MAX):
        problems.append(
            f"{where}: defaultValue must be a string of at most {spec_rules.DEFAULT_TEXT_MAX} characters"
        )
    if kind == "optional":
        children = seg.get("segments")
        if inside_optional:
            problems.append(f"{where}: an optional fragment may hold only text, blanks and lists")
        if not isinstance(children, list) or not children:
            problems.append(f"{where}: an optional fragment needs at least one segment")
        else:
            for n, child in enumerate(children):
                problems.extend(
                    _segment_problems(child, f"{where}.segments[{n}]", inside_optional=True)
                )
    return problems


def _input_problems(item: Any, where: str) -> list[str]:
    if not isinstance(item, dict) or item.get("kind") not in spec_rules.INPUT_KINDS:
        return [f"{where}: not a known input (one of {', '.join(spec_rules.INPUT_KINDS)})"]
    kind = item["kind"]
    problems = _unknown(item, INPUT_FIELDS[kind], where)
    if not (_is_str(item.get("key")) and KEY_RE.match(item["key"])):
        problems.append(
            f"{where}: key must be letters, digits and underscores, starting with a letter (max 32)"
        )
    if not isinstance(item.get("required"), bool):
        problems.append(f"{where}: required must be true or false")
    for name in ("label", "placeholder", "itemLabel"):
        if name in item and not _is_str(item[name], 0, 60):
            problems.append(f"{where}: {name} must be a string of at most 60 characters")
    if kind == "text":
        if "default" in item and not _is_str(item["default"], 0, spec_rules.DEFAULT_TEXT_MAX):
            problems.append(
                f"{where}: default must be a string of at most {spec_rules.DEFAULT_TEXT_MAX} characters"
            )
        if "maxLength" in item and not _int_in(item["maxLength"], 1, spec_rules.DEFAULT_TEXT_MAX):
            problems.append(f"{where}: maxLength must be 1..{spec_rules.DEFAULT_TEXT_MAX}")
        if "multiline" in item and not isinstance(item["multiline"], bool):
            problems.append(f"{where}: multiline must be true or false")
        if "transform" in item and item["transform"] not in spec_rules.TRANSFORMS:
            problems.append(f"{where}: transform must be one of {', '.join(spec_rules.TRANSFORMS)}")
        examples = item.get("examples")
        if "examples" in item and not (
            isinstance(examples, list)
            and len(examples) <= 12
            and all(_is_str(e, 1, 80) for e in examples)
        ):
            problems.append(f"{where}: examples must be up to 12 strings of at most 80 characters")
    elif kind == "list":
        if not _int_in(item.get("max"), 1, 50):
            problems.append(f"{where}: max must be 1..50")
        if "min" in item and not _int_in(item["min"], 1, 50):
            problems.append(f"{where}: min must be 1..50")
        if "itemMaxLength" in item and not _int_in(item["itemMaxLength"], 1, 80):
            problems.append(f"{where}: itemMaxLength must be 1..80")
        if "itemTransform" in item and item["itemTransform"] not in spec_rules.TRANSFORMS:
            problems.append(
                f"{where}: itemTransform must be one of {', '.join(spec_rules.TRANSFORMS)}"
            )
        if "join" in item and item["join"] not in spec_rules.LIST_JOINS:
            problems.append(
                f"{where}: join must be one of {', '.join(repr(j) for j in spec_rules.LIST_JOINS)}"
            )
        sugg = item.get("suggestions")
        if "suggestions" in item and not (
            isinstance(sugg, list) and len(sugg) <= 40 and all(_is_str(e, 1, 80) for e in sugg)
        ):
            problems.append(
                f"{where}: suggestions must be up to 40 strings of at most 80 characters"
            )
    else:
        options = item.get("options")
        ok = (
            isinstance(options, list)
            and 0 < len(options) <= 20
            and all(
                isinstance(o, dict)
                and set(o) == {"value", "label"}
                and _is_str(o["value"], 1, 40)
                and _is_str(o["label"], 1, 40)
                for o in options
            )
        )
        if not ok:
            problems.append(
                f'{where}: options must be a list of {{"value","label"}} (1-20, strings of at most 40)'
            )
        if "default" in item and not _is_str(item["default"], 0, 40):
            problems.append(f"{where}: default must be a string")
    return problems


def template_shape_problems(template: Any) -> list[str]:
    """Is this JSON the shape the app's template renderer reads? The app trusts
    these shapes, so nothing is checked later that is not checked here."""
    if not isinstance(template, dict):
        return ["template must be an object"]
    problems = _unknown(template, TEMPLATE_FIELDS, "template")
    ideas = template.get("ideas")
    if not isinstance(ideas, list) or not 1 <= len(ideas) <= 8:
        problems.append("template: ideas must be a list of 1-8")
    else:
        for n, idea in enumerate(ideas):
            where = f"ideas[{n}]"
            if not isinstance(idea, dict):
                problems.append(f"{where}: must be an object")
                continue
            problems.extend(_unknown(idea, {"label", "isTemplate", "segments"}, where))
            if not _is_str(idea.get("label"), 1, 40):
                problems.append(f"{where}: label must be 1-40 characters")
            if not isinstance(idea.get("isTemplate"), bool):
                problems.append(f"{where}: isTemplate must be true or false")
            if n == 0 and idea.get("isTemplate") is not True:
                problems.append(
                    f"{where}: the first idea is the template itself (isTemplate: true)"
                )
            segments = idea.get("segments")
            if not isinstance(segments, list) or not 1 <= len(segments) <= 60:
                problems.append(f"{where}: segments must be a list of 1-60")
            else:
                for m, seg in enumerate(segments):
                    problems.extend(
                        _segment_problems(seg, f"{where}.segments[{m}]", inside_optional=False)
                    )
    if not _is_str(template.get("generatingStep"), 1, 80):
        problems.append("template: generatingStep must be 1-80 characters")
    copy = template.get("copy")
    if (
        not isinstance(copy, dict)
        or set(copy) != set(COPY_KEYS)
        or not all(_is_str(v, 0, 200) for v in copy.values())
    ):
        problems.append(
            f"template: copy must have exactly {', '.join(COPY_KEYS)}, each a string of at most 200 characters"
        )
    if "referenceRole" in template and template["referenceRole"] not in (
        "style",
        "scene",
        "couple",
    ):
        problems.append('template: referenceRole must be "style", "scene" or "couple"')
    if "referenceIsPhoto" in template and not isinstance(template["referenceIsPhoto"], bool):
        problems.append("template: referenceIsPhoto must be true or false")
    examples = template.get("examples")
    if "examples" in template and not (
        isinstance(examples, dict)
        and all(
            isinstance(v, list) and len(v) <= 12 and all(_is_str(e, 1, 80) for e in v)
            for v in examples.values()
        )
    ):
        problems.append("template: examples must map a blank key to up to 12 strings")
    inputs = template.get("inputs")
    if "inputs" in template:
        if not isinstance(inputs, list) or len(inputs) > 20:
            problems.append("template: inputs must be a list of at most 20")
        else:
            for n, item in enumerate(inputs):
                problems.extend(_input_problems(item, f"inputs[{n}]"))
    return problems


def _asset_problems(asset: Any, where: str) -> list[str]:
    if not isinstance(asset, dict):
        return [f"{where}: must be an object with path and sha256"]
    problems = [
        f'{where}: unknown field "{k}"' for k in asset if k not in ("path", "sha256", "url")
    ]
    if not is_safe_asset_path(asset.get("path")):
        problems.append(f"{where}: path must be a plain path under assets/")
    if not (isinstance(asset.get("sha256"), str) and HASH_RE.match(asset["sha256"])):
        problems.append(f"{where}: sha256 must be 4-128 letters, digits, - or _")
    return problems


def style_problems(style: Any, *, depth: int = 0) -> list[str]:
    """Everything wrong with one template, in plain sentences; empty means it
    can be saved. Pictures are checked for shape here and for existence when
    saving."""
    if not isinstance(style, dict):
        return ["a template must be an object"]
    problems = _unknown(style, STYLE_FIELDS, "template")
    if not (_is_str(style.get("id")) and ID_RE.match(style["id"])):
        problems.append(
            "id must be lowercase letters, digits and hyphens, starting with a letter or digit (max 63)"
        )
    if not _is_str(style.get("name"), 1, 60):
        problems.append("name must be 1-60 characters")
    if not _is_str(style.get("description"), 0, 200):
        problems.append("description must be at most 200 characters")
    if not _is_str(style.get("prompt"), 0, 400):
        problems.append("prompt must be at most 400 characters")
    if not _int_in(style.get("creditCost"), 0, 1000):
        problems.append("creditCost must be a whole number 0..1000")
    if not isinstance(style.get("pro"), bool):
        problems.append("pro must be true or false")
    if "requires" in style and not (
        isinstance(style["requires"], list) and all(isinstance(r, str) for r in style["requires"])
    ):
        problems.append("requires must be a list of strings")
    if "tags" in style:
        tags = style["tags"]
        if depth > 0:
            problems.append("a variant cannot have tags of its own")
        elif not (
            isinstance(tags, list)
            and len(tags) <= MAX_TAGS
            and all(isinstance(t, str) and ID_RE.match(t) for t in tags)
            and len(set(tags)) == len(tags)
        ):
            problems.append(
                f"tags must be a list of at most {MAX_TAGS} different category ids "
                "(lowercase letters, digits and hyphens)"
            )
    assets = style.get("assets")
    if not isinstance(assets, dict):
        problems.append("assets must include a reference picture")
    else:
        problems.extend(_unknown(assets, {"reference", "card", "examples"}, "assets"))
        problems.extend(_asset_problems(assets.get("reference"), "assets.reference"))
        if "card" in assets:
            problems.extend(_asset_problems(assets["card"], "assets.card"))
        if "examples" in assets:
            examples = assets["examples"]
            if not isinstance(examples, list) or len(examples) > MAX_EXAMPLES:
                problems.append(f"assets.examples must be a list of at most {MAX_EXAMPLES}")
            else:
                for n, example in enumerate(examples):
                    problems.extend(_asset_problems(example, f"assets.examples[{n}]"))
    if "template" in style:
        shape = template_shape_problems(style["template"])
        problems.extend(shape)
        if not shape:
            computed = spec_rules.capabilities_used_by(style["template"])
            problems.extend(spec_rules.validate_template_spec(style["template"], computed))
    if "variants" in style:
        variants = style["variants"]
        if depth > 0:
            problems.append("a variant cannot have variants of its own")
        elif not isinstance(variants, list) or len(variants) > 5:
            problems.append("variants must be a list of at most 5")
        else:
            for variant in variants:
                label = variant.get("id", "?") if isinstance(variant, dict) else "?"
                problems.extend(f'variant "{label}": {p}' for p in style_problems(variant, depth=1))
    return problems


def _ids_of(styles: list[Json]) -> list[str]:
    out: list[str] = []
    for s in styles:
        out.append(s["id"])
        out.extend(v["id"] for v in s.get("variants", []))
    return out


def _normalise(style: Json) -> Json:
    """`requires` is derived from the template, never trusted from the client."""
    out = {k: v for k, v in style.items() if k != "requires"}
    out["assets"] = {
        k: (
            {"path": v["path"], "sha256": v["sha256"]}
            if k != "examples"
            else [{"path": e["path"], "sha256": e["sha256"]} for e in v]
        )
        for k, v in style["assets"].items()
    }
    if "template" in style:
        out["requires"] = spec_rules.capabilities_used_by(style["template"])
    if "variants" in style:
        out["variants"] = [_normalise(v) for v in style["variants"]]
    return out


def _asset_paths(style: Json) -> list[str]:
    assets = style["assets"]
    paths = [assets["reference"]["path"]]
    if "card" in assets:
        paths.append(assets["card"]["path"])
    paths.extend(e["path"] for e in assets.get("examples", []))
    for variant in style.get("variants", []):
        paths.extend(_asset_paths(variant))
    return paths


# --------------------------------------------------------------- the catalogue


LAYOUTS = ("scroller", "wide", "compare", "grid")
MAX_CATEGORIES = 24
MAX_TRENDING = 24
MAX_TAGS = 8
DEFAULT_CATEGORY: Json = {"id": "start-here", "name": "Start here", "layout": "scroller"}
CATEGORY_FIELDS = {"id", "name", "layout", "styles"}
STALE = "Someone else changed the templates since you opened this page. Reload and try again."


def _empty() -> Json:
    return {"schemaVersion": SCHEMA_VERSION, "catalogueId": "", "generatedAt": "", "categories": []}


def normalise_manifest(raw: Any) -> Json:
    """The catalogue as categories. A version-1 catalogue (one flat list of
    templates) becomes a single "Start here" category, so nothing already
    published is lost or has to be republished."""
    if not isinstance(raw, dict) or raw.get("schemaVersion") not in ACCEPTED_VERSIONS:
        raise TemplateAdminError(
            502, "The stored catalogue is not in a format this admin page understands."
        )
    if isinstance(raw.get("categories"), list):
        categories = raw["categories"]
    elif isinstance(raw.get("styles"), list):
        categories = [{**DEFAULT_CATEGORY, "styles": raw["styles"]}]
    else:
        raise TemplateAdminError(
            502, "The stored catalogue is not in a format this admin page understands."
        )
    rest = {k: v for k, v in raw.items() if k not in ("styles", "categories", "schemaVersion")}
    return {**rest, "schemaVersion": SCHEMA_VERSION, "categories": categories}


def category_problems(category: Any) -> list[str]:
    """Everything wrong with a category's own settings (not its templates)."""
    if not isinstance(category, dict):
        return ["a category must be an object"]
    problems = _unknown(category, CATEGORY_FIELDS, "category")
    if not (_is_str(category.get("id")) and ID_RE.match(category["id"])):
        problems.append("id must be lowercase letters, digits and hyphens (max 63)")
    if not _is_str(category.get("name"), 1, 40):
        problems.append("name must be 1-40 characters")
    if category.get("layout") not in LAYOUTS:
        problems.append(f"layout must be one of {', '.join(LAYOUTS)}")
    return problems


def all_styles(manifest: Json) -> list[Json]:
    return [s for c in manifest["categories"] for s in c.get("styles", [])]


def _locate(manifest: Json, style_id: str) -> tuple[Json, int] | None:
    for category in manifest["categories"]:
        for index, style in enumerate(category.get("styles", [])):
            if style.get("id") == style_id:
                return category, index
    return None


def _category(manifest: Json, category_id: str) -> Json:
    for category in manifest["categories"]:
        if category.get("id") == category_id:
            return category  # type: ignore[no-any-return]
    raise TemplateAdminError(404, "There is no category with that id.")


async def load(store: TemplateAdminStore) -> tuple[Json, int]:
    """The catalogue as categories, and its generation (0 before the first
    publish)."""
    try:
        data, generation = await store.read_catalog_state()
    except CatalogueConflictError as exc:
        raise TemplateAdminError(
            409, "The catalogue changed while it was being read. Reload and try again."
        ) from exc
    if data is None:
        return _empty(), 0
    try:
        raw = json.loads(data)
    except ValueError as exc:
        raise TemplateAdminError(
            502,
            "The stored catalogue is not valid JSON; restore the previous version of catalog.json.",
        ) from exc
    return normalise_manifest(raw), generation


def _stamp(manifest: Json, actor: str, action: str, subject: str | None, now: datetime) -> None:
    manifest["catalogueId"] = f"release-{now.strftime('%Y%m%d%H%M%S')}"
    manifest["generatedAt"] = now.isoformat().replace("+00:00", "Z")
    changes = list(manifest.get("changes", []))
    changes.append(
        {
            "at": manifest["generatedAt"],
            "actor": actor,
            "action": action,
            **({"id": subject} if subject else {}),
        }
    )
    manifest["changes"] = changes[-MAX_CHANGES:]


async def _write(store: TemplateAdminStore, manifest: Json, expected_generation: int) -> int:
    try:
        return await store.write_catalog(
            (json.dumps(manifest, indent=2) + "\n").encode(), expected_generation
        )
    except CatalogueConflictError as exc:
        raise TemplateAdminError(
            409,
            "Someone else changed the templates since you opened this page. Reload to see their change, then redo yours.",
        ) from exc


async def _current(store: TemplateAdminStore, expected_generation: int) -> tuple[Json, int]:
    manifest, generation = await load(store)
    if generation != expected_generation:
        raise TemplateAdminError(409, STALE)
    return manifest, generation


async def save_style(
    store: TemplateAdminStore,
    style: Json,
    *,
    expected_generation: int,
    actor: str,
    category_id: str | None = None,
    position: Literal["start", "end", "keep"] = "keep",
    now: datetime | None = None,
) -> tuple[Json, int]:
    """Adds or replaces one template, in a category. A template that already
    exists keeps its category unless `category_id` names another (it is moved).
    Returns the saved template and the new generation."""
    problems = style_problems(style)
    if problems:
        raise TemplateAdminError(
            422, "This template has problems the app would not accept.", problems
        )
    manifest, generation = await _current(store, expected_generation)
    clean = _normalise(style)
    for path in _asset_paths(clean):
        if not await store.asset_exists(path):
            raise TemplateAdminError(
                422,
                "A picture this template uses is not in the bucket.",
                [f"missing picture: {path}"],
            )
    found = _locate(manifest, clean["id"])
    others = [s for s in all_styles(manifest) if s.get("id") != clean["id"]]
    clash = set(_ids_of([clean])) & set(_ids_of(others))
    if clash:
        raise TemplateAdminError(
            422,
            "An id is already used by another template.",
            [f'duplicate id "{c}"' for c in sorted(clash)],
        )
    if found is None and len(all_styles(manifest)) >= MAX_STYLES:
        raise TemplateAdminError(422, f"The shelf is full ({MAX_STYLES} templates).")

    if category_id is not None:
        target = _category(manifest, category_id)
    elif found is not None:
        target = found[0]
    elif manifest["categories"]:
        target = manifest["categories"][0]
    else:  # the very first template makes the first category
        target = {**DEFAULT_CATEGORY, "styles": []}
        manifest["categories"].append(target)

    # Tags: the other categories this template also appears in. A save that does
    # not mention them keeps the ones it has (an editor that predates tags must
    # not wipe them); `tags: []` clears them. Its own category is never a tag.
    if "tags" not in clean and found is not None:
        kept = found[0]["styles"][found[1]].get("tags")
        if kept:
            clean["tags"] = list(kept)
    if "tags" in clean:
        known_categories = {c.get("id") for c in manifest["categories"]}
        unknown_tags = [t for t in clean["tags"] if t not in known_categories]
        if unknown_tags:
            raise TemplateAdminError(
                422,
                "Tags name categories that do not exist.",
                [f'no category "{t}"' for t in unknown_tags],
            )
        extra = [t for t in clean["tags"] if t != target.get("id")]
        if extra:
            clean["tags"] = extra
        else:
            clean.pop("tags")
    styles: list[Json] = target.setdefault("styles", [])

    moved = found is not None and found[0] is not target
    if found is not None and not moved:
        index = found[1]
        if position == "start":
            styles.insert(0, styles.pop(index))
            styles[0] = clean
        elif position == "end":
            styles.append(styles.pop(index))
            styles[-1] = clean
        else:
            styles[index] = clean
    else:
        if found is not None:
            found[0]["styles"].pop(found[1])
        styles.insert(len(styles) if position == "end" else 0, clean)
    action = "added" if found is None else "moved" if moved else "edited"
    _stamp(manifest, actor, action, clean["id"], now or datetime.now(UTC))
    return clean, await _write(store, manifest, generation)


async def delete_style(
    store: TemplateAdminStore,
    style_id: str,
    *,
    expected_generation: int,
    actor: str,
    now: datetime | None = None,
) -> int:
    manifest, generation = await _current(store, expected_generation)
    found = _locate(manifest, style_id)
    if found is None:
        raise TemplateAdminError(404, "There is no template with that id.")
    found[0]["styles"].pop(found[1])
    trending = manifest.get("trending")
    if isinstance(trending, dict) and style_id in trending.get("ids", []):
        trending["ids"] = [i for i in trending["ids"] if i != style_id]  # no dangling pick
    _stamp(manifest, actor, "deleted", style_id, now or datetime.now(UTC))
    return await _write(store, manifest, generation)


def trending_ids(manifest: Json) -> list[str]:
    """The templates picked for Home's Trending row, in order (ids that no
    longer exist are left out)."""
    raw = manifest.get("trending")
    ids = raw.get("ids", []) if isinstance(raw, dict) else []
    known = {s.get("id") for s in all_styles(manifest)}
    return [i for i in ids if isinstance(i, str) and i in known]


async def save_trending(
    store: TemplateAdminStore,
    ids: list[str],
    *,
    expected_generation: int,
    actor: str,
    now: datetime | None = None,
) -> int:
    """Picks (and orders) the templates of Home's Trending row. They stay in
    their own categories too; the row is a mix across all of them, so it reads
    as recommendations. An empty list removes the row."""
    manifest, generation = await _current(store, expected_generation)
    known = {s.get("id") for s in all_styles(manifest)}
    if len(set(ids)) != len(ids):
        raise TemplateAdminError(422, "A template can be in Trending only once.")
    if len(ids) > MAX_TRENDING:
        raise TemplateAdminError(422, f"Trending can hold at most {MAX_TRENDING} templates.")
    unknown = [i for i in ids if i not in known]
    if unknown:
        raise TemplateAdminError(
            422,
            "Trending names templates that do not exist.",
            [f'no template "{i}"' for i in unknown],
        )
    if ids:
        manifest["trending"] = {"ids": ids}
    else:
        manifest.pop("trending", None)
    _stamp(manifest, actor, "trending", None, now or datetime.now(UTC))
    return await _write(store, manifest, generation)


async def reorder(
    store: TemplateAdminStore,
    category_id: str,
    ids: list[str],
    *,
    expected_generation: int,
    actor: str,
    now: datetime | None = None,
) -> int:
    """New order for the templates of one category (every template exactly once)."""
    manifest, generation = await _current(store, expected_generation)
    category = _category(manifest, category_id)
    by_id = {s["id"]: s for s in category.get("styles", [])}
    if sorted(ids) != sorted(by_id) or len(set(ids)) != len(ids):
        raise TemplateAdminError(
            422, "The new order must list every template of the category exactly once."
        )
    category["styles"] = [by_id[i] for i in ids]
    _stamp(manifest, actor, "reordered", category_id, now or datetime.now(UTC))
    return await _write(store, manifest, generation)


async def save_category(
    store: TemplateAdminStore,
    category: Json,
    *,
    expected_generation: int,
    actor: str,
    position: Literal["start", "end", "keep"] = "keep",
    now: datetime | None = None,
) -> tuple[Json, int]:
    """Adds a category, or changes the name and layout of one (its templates
    stay). A new category goes last unless `position` says otherwise."""
    problems = category_problems({k: v for k, v in category.items() if k != "styles"})
    if problems:
        raise TemplateAdminError(422, "This category has problems.", problems)
    manifest, generation = await _current(store, expected_generation)
    categories: list[Json] = manifest["categories"]
    index = next((i for i, c in enumerate(categories) if c.get("id") == category["id"]), None)
    clean = {"id": category["id"], "name": category["name"].strip(), "layout": category["layout"]}
    if index is None:
        if len(categories) >= MAX_CATEGORIES:
            raise TemplateAdminError(422, f"There can be at most {MAX_CATEGORIES} categories.")
        categories.insert(0 if position == "start" else len(categories), {**clean, "styles": []})
        action = "category added"
    else:
        categories[index] = {**categories[index], **clean}
        if position == "start":
            categories.insert(0, categories.pop(index))
        elif position == "end":
            categories.append(categories.pop(index))
        action = "category edited"
    _stamp(manifest, actor, action, clean["id"], now or datetime.now(UTC))
    return clean, await _write(store, manifest, generation)


async def delete_category(
    store: TemplateAdminStore,
    category_id: str,
    *,
    expected_generation: int,
    actor: str,
    now: datetime | None = None,
) -> int:
    """Removes an empty category. One with templates in it is refused: moving or
    removing those is a decision, not a side effect."""
    manifest, generation = await _current(store, expected_generation)
    category = _category(manifest, category_id)
    count = len(category.get("styles", []))
    if count:
        raise TemplateAdminError(
            422,
            f"This category still has {count} template{'s' if count != 1 else ''}. "
            "Move or remove them first.",
        )
    manifest["categories"] = [c for c in manifest["categories"] if c is not category]
    for style in all_styles(manifest):  # a tag for a category that is gone would dangle
        if category_id in style.get("tags", []):
            remaining = [t for t in style["tags"] if t != category_id]
            if remaining:
                style["tags"] = remaining
            else:
                style.pop("tags")
    _stamp(manifest, actor, "category deleted", category_id, now or datetime.now(UTC))
    return await _write(store, manifest, generation)


async def reorder_categories(
    store: TemplateAdminStore,
    ids: list[str],
    *,
    expected_generation: int,
    actor: str,
    now: datetime | None = None,
) -> int:
    manifest, generation = await _current(store, expected_generation)
    by_id = {c["id"]: c for c in manifest["categories"]}
    if sorted(ids) != sorted(by_id) or len(set(ids)) != len(ids):
        raise TemplateAdminError(422, "The new order must list every category exactly once.")
    manifest["categories"] = [by_id[i] for i in ids]
    _stamp(manifest, actor, "categories reordered", None, now or datetime.now(UTC))
    return await _write(store, manifest, generation)


# ------------------------------------------------------------------- pictures

_FORMATS = {
    "JPEG": ("image/jpeg", "jpg"),
    "PNG": ("image/png", "png"),
    "WEBP": ("image/webp", "webp"),
}


def _slug(filename: str) -> str:
    stem = filename.rsplit("/", 1)[-1].rsplit(".", 1)[0].lower()
    slug = re.sub(r"[^a-z0-9]+", "-", stem).strip("-")[:40]
    return slug or "image"


def _asset(data: bytes, name: str) -> Json:
    digest = hashlib.sha256(data).hexdigest()
    return {"path": f"assets/{digest[:16]}/{name}", "sha256": digest[:32]}


async def upload_picture(
    store: TemplateAdminStore, filename: str, data: bytes, *, make_card: bool
) -> Json:
    """Checks a picture, stores it under its hash, and (by default) makes the
    card-size copy Home draws. Returns `{reference, card?}` ready to put in a
    template's `assets`."""
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise TemplateAdminError(
            413, f"A picture must be 1 byte to {MAX_IMAGE_BYTES // (1024 * 1024)} MB."
        )
    try:
        with Image.open(io.BytesIO(data)) as probe:
            fmt = probe.format or ""
            width, height = probe.size
            probe.verify()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise TemplateAdminError(
            422, "That file is not a picture the app can use (JPEG, PNG or WebP)."
        ) from exc
    if fmt not in _FORMATS:
        raise TemplateAdminError(422, "Use a JPEG, PNG or WebP picture.")
    if min(width, height) < MIN_IMAGE_SIDE or max(width, height) > MAX_IMAGE_SIDE:
        raise TemplateAdminError(
            422,
            f"A picture's sides must be {MIN_IMAGE_SIDE}-{MAX_IMAGE_SIDE} pixels; this one is {width}x{height}.",
        )
    if fmt == "WEBP":
        # A template's reference goes back to the server as one of the model's
        # input pictures, and the edit API takes JPEG and PNG only (`assets`
        # router's DECODABLE), so a WebP reference could never be used: store
        # it as a JPEG. The card (what Home draws) stays WebP.
        with Image.open(io.BytesIO(data)) as source:
            flat = ImageOps.exif_transpose(source)
            if flat.mode in ("RGBA", "LA", "P"):
                flat = flat.convert("RGBA")
                backdrop = Image.new("RGB", flat.size, (255, 255, 255))
                backdrop.paste(flat, mask=flat.getchannel("A"))
                flat = backdrop
            flat = flat.convert("RGB")
        jpeg = io.BytesIO()
        flat.save(jpeg, format="JPEG", quality=92, optimize=True)
        data, fmt = jpeg.getvalue(), "JPEG"
    content_type, ext = _FORMATS[fmt]
    slug = _slug(filename)
    reference = {**_asset(data, f"{slug}.{ext}"), "width": width, "height": height}
    await store.put_asset(reference["path"], data, content_type)
    out: Json = {"reference": reference}
    if make_card:
        with Image.open(io.BytesIO(data)) as source:
            image = ImageOps.exif_transpose(source).convert("RGB")
        image.thumbnail((CARD_WIDTH, CARD_MAX_HEIGHT))
        buffer = io.BytesIO()
        image.save(buffer, format="WEBP", quality=82)
        card_bytes = buffer.getvalue()
        card = {**_asset(card_bytes, f"{slug}.webp"), "width": image.width, "height": image.height}
        await store.put_asset(card["path"], card_bytes, "image/webp")
        out["card"] = card
    return out
