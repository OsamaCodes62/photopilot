# ruff: noqa: E501
"""Builds the import plan for the couple templates.

    uv run python scripts/couple_templates/build_plan.py COUPLE_PHOTOS_DIR OUT_DIR

Writes OUT_DIR/couple_plan.json (for `scripts/import_templates.py`, "design"
mode) and the reference pictures it names, with the corner that carries a small
generator watermark cropped off where a definition says so.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from definitions import (
    ASSIGN,
    BY_POSITION,
    NEW_CATEGORIES,
    NO_TEXT,
    PICKS,
    SUFFIX,
    TEXT_TEMPLATES,
    T,
)
from pack_definitions import P as PACK

PICKS = {**PICKS, **{i["id"]: i["pick"] for i in PACK if "pick" in i}}
#: The pack templates take the pose and framing from the picture but the
#: setting, clothing and palette from their own description.
PACK_SUFFIX = (
    " The two people shown in the reference are stand-ins: replace them completely, face and hair included, "
    "so nothing of their faces remains. Both people must stay clearly recognisable as themselves: keep each "
    "person's own face, skin tone, hair colour and style, age and build exactly as in their own photo, and "
    "never swap, blend or average their faces. Keep the reference's pose, framing and camera angle, but take "
    "the setting, clothing, styling and colour palette from this description."
)

CROP_FRACTION = 0.08  # right and bottom edge, where the watermark star sits

COPY = {
    "refTitle": "Choose the scene",
    "refSub": "The couple picture to recreate with the two of you.",
    "photoTitle": "Choose your photo",
    "photoSub": "A clear, front-facing photo of you.",
    "bothSub": "Start with your photo, then your partner's.",
    "refNeed": "a couple picture",
}


def text(value: str) -> dict[str, Any]:
    return {"kind": "text", "text": value}


def image(role: str) -> dict[str, Any]:
    return {"kind": "image", "role": role}


def blank(key: str, placeholder: str) -> dict[str, Any]:
    return {"kind": "blank", "key": key, "placeholder": placeholder, "defaultValue": ""}


#: Pictures that are adverts or collages, never to be used as a template.
EXCLUDED = {
    "india_wedding:15",  # "Want more? 50+ poses" advert
    "india_wedding:2",
    "india_wedding:24",
    "wedding:1",
    "us_engagement:7",
    "us_engagement:16",
    "europe_oldmoney:22",
    "insp:19",
    "insp:22",
    "insp:23",
    "insp:25",  # collages
    "europe_oldmoney:11",  # carries overlaid text
}


def source_path(root: Path, src: str) -> Path:
    if src in EXCLUDED:
        raise SystemExit(f"{src} is excluded (advert)")
    group, number = src.split(":")
    if group == "insp":
        return (
            root
            / "ai_couple_photo_inspiration"
            / f"ai_couple_photo_inspiration_{int(number):02d}.jpg"
        )
    return root / "ai_couple_trending_by_category" / group / f"{group}_{int(number):02d}.jpg"


def prepared(root: Path, out: Path, item: dict[str, Any]) -> Path:
    path = source_path(root, item["src"])
    if not path.exists():
        raise SystemExit(f"missing picture: {path}")
    if not item.get("crop"):
        return path
    image_ = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    width, height = image_.size
    cropped = image_.crop(
        (0, 0, int(width * (1 - CROP_FRACTION)), int(height * (1 - CROP_FRACTION)))
    )
    target = out / "pictures" / f"{item['id']}.jpg"
    target.parent.mkdir(parents=True, exist_ok=True)
    cropped.save(target, quality=93)
    return target


def where_input(where: tuple[tuple[str, str], tuple[str, str]]) -> dict[str, Any]:
    return {
        "kind": "choice",
        "key": "where",
        "label": "WHERE DO YOU STAND?",
        "required": False,
        "default": where[0][0],
        "options": [{"value": value, "label": label} for value, label in where],
    }


def lead_in(item: dict[str, Any]) -> list[dict[str, Any]]:
    if item.get("outfits"):  # position follows the outfit
        return [
            text("Recreate "),
            image("ref"),
            text(" as a new photograph of two real people. "),
            image("photo"),
            text(" wears "),
            blank("who", "the suit"),
            text(" and takes that outfit's place in the picture; "),
            image("partner"),
            text(" wears the other outfit and takes its place. "),
        ]
    return [
        text("Recreate "),
        image("ref"),
        text(" as a new photograph of two real people. "),
        image("photo"),
        text(" stands "),
        blank("where", "on the left"),
        text(" and "),
        image("partner"),
        text(" takes the other position. "),
    ]


def who_input(item: dict[str, Any]) -> dict[str, Any]:
    first, second = PICKS[item["id"]]
    return {
        "kind": "choice",
        "key": "who",
        "label": "YOU WEAR",
        "required": True,
        "options": [
            {"value": first[0], "label": first[1]},
            {"value": second[0], "label": second[1]},
        ],
    }


def build_item(item: dict[str, Any], picture: Path) -> dict[str, Any]:
    pack = "pack" in item
    outfits = item.get("outfits")
    if outfits and item["id"] not in PICKS:
        raise SystemExit(f"{item['id']}: outfits need an entry in PICKS")
    inputs = [who_input(item) if outfits else where_input(item["where"])]
    segments = lead_in(item)
    if "lead" in item:  # a template with text the person can change
        segments.append(text(item["lead"]))
        before, key, after = item["text_clause"]
        segments += [text(before), blank(key, "your text"), text(after)]
        o_before, o_key, o_after = item["optional_clause"]
        segments.append(
            {
                "kind": "optional",
                "key": o_key,
                "segments": [text(o_before), blank(o_key, "your text"), text(o_after)],
            }
        )
        segments.append(text("." + item["extra"] + SUFFIX))
        inputs += item["inputs"]
    else:
        # One optional line for anything the picture cannot say (both in suits,
        # no veil, add glasses...), so every couple is catered for.
        scene = item["scene"]
        if item.get("dress"):
            scene += " " + item["dress"] + ASSIGN
        if outfits:
            scene += f" The person {item['where'][0][0]} wears {outfits[0]}; the person {item['where'][1][0]} wears {outfits[1]}."
        segments.append(text(scene))
        var = item.get("var")
        if var:
            key, ph = var["key"], var["placeholder"]
            segments.append(text(var["before"]))
            if var["kind"] == "optional":
                segments[-1] = {
                    "kind": "optional",
                    "key": key,
                    "segments": [text(var["before"]), blank(key, ph), text(var["after"])],
                }
            else:
                segments += [blank(key, ph), text(var["after"])]
            if var["kind"] == "choice":
                opts = [{"value": o, "label": o[0].upper() + o[1:]} for o in var["options"]]
                inputs.append(
                    {
                        "kind": "choice",
                        "key": key,
                        "label": var["label"],
                        "required": False,
                        "default": opts[0]["value"],
                        "options": opts,
                    }
                )
            else:
                spec = {
                    "kind": "text",
                    "key": key,
                    "label": var["label"],
                    "required": False,
                    "default": var["placeholder"],
                    "maxLength": var["maxLength"],
                    "placeholder": var["placeholder"],
                }
                if "examples" in var:
                    spec["examples"] = var["examples"]
                inputs.append(spec)
        segments.append(
            {
                "kind": "optional",
                "key": "note",
                "segments": [text(" Also: "), blank("note", "your change"), text(".")],
            }
        )
        tail = PACK_SUFFIX if pack else SUFFIX + ("" if outfits else BY_POSITION) + NO_TEXT
        segments.append(text(tail))
        inputs.append(
            {
                "kind": "text",
                "key": "note",
                "label": "ANYTHING TO CHANGE?",
                "required": False,
                "maxLength": 80,
                "placeholder": "e.g. both in suits",
                "examples": ["both in suits", "no veil", "add glasses", "smiling more"],
            }
        )
    summary = f"Recreate the reference as a portrait of two people. {item['scene'] if 'scene' in item else item['lead']}"[
        :400
    ]
    return {
        "file": str(picture),
        "id": item["id"],
        "name": item["name"],
        "cat": "couples",
        "tags": item["tags"],
        "mode": "design",
        "segments": segments,
        "inputs": inputs,
        "referenceRole": "couple",
        "copy": COPY,
        "desc": item["desc"],
        "prompt": summary,
    }


def main() -> None:
    root, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    items = [build_item(i, prepared(root, out, i)) for i in [*T, *TEXT_TEMPLATES, *PACK]]
    ids = [i["id"] for i in items]
    assert len(set(ids)) == len(ids), "duplicate ids"
    for i in items:
        assert len(i["desc"]) <= 200 and len(i["name"]) <= 40, i["id"]
    (out / "couple_plan.json").write_text(
        json.dumps({"categories": NEW_CATEGORIES, "items": items}, ensure_ascii=False, indent=1)
    )
    print(f"{len(items)} templates -> {out / 'couple_plan.json'}")


if __name__ == "__main__":
    main()
