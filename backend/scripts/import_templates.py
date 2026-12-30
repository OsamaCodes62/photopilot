# ruff: noqa: E501
"""Adds a batch of picture templates to a catalogue through the admin API.

    uv run python scripts/import_templates.py PLAN.json --base-url http://127.0.0.1:8001 --token ...

PLAN.json: {"categories": [{id, name, layout}], "items": [{file, id, name, cat,
mode, ...}]}. Each item is one picture plus one sentence:

- mode "replace": the person in the picture is swapped for the user's photo;
- mode "restyle" (`what`): the user's photo becomes `what`, in the picture's style;
- mode "custom" (`segs`, `desc`, `prompt`): the sentence is segs[0] + photo +
  segs[1] + picture + ".", for pictures that come with their own prompt;
- mode "design" (`segments`, `desc`, `prompt`): the sentence is `segments` as
  given (text and image segments), for long prompts. `requires` is worked out
  from the sentence with the backend's own rules (e.g. "longprompt@1" for a
  sentence older apps could not send), so the server accepts it.

Everything goes through the same checks as the admin page, so a template the
app would refuse is refused here. Already-present ids are skipped, so a run can
be repeated; categories are created if they do not exist. Writes to whatever
backend --base-url names: use the testing one first.
"""

from __future__ import annotations

import argparse
import base64
import json
import sys
import time
from pathlib import Path
from typing import Any

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.services import template_spec

COPY_REPLACE = {
    "refTitle": "Choose the scene",
    "refSub": "Replaces the scene you removed. You will be placed into this image in place of its person.",
    "photoTitle": "Choose your photo",
    "photoSub": "Replaces Photo 1 you removed. This is the person who goes into the scene.",
    "bothSub": "You removed both images. Start with your photo, then pick the scene to put yourself in.",
    "refNeed": "a scene",
}
COPY_STYLE = {
    "refTitle": "Choose a style reference",
    "refSub": "Replaces the reference you removed. Your photo will be restyled to look like this image.",
    "photoTitle": "Choose the photo to edit",
    "photoSub": "Replaces Photo 1 you removed. This is the photo the template changes.",
    "bothSub": "You removed both images. Start with the photo the template changes, then pick a style reference.",
    "refNeed": "a style reference",
}
KEEP = "keeping the original pose, styling, lighting, composition and background"


def text(value: str) -> dict[str, Any]:
    return {"kind": "text", "text": value}


def image(role: str) -> dict[str, Any]:
    return {"kind": "image", "role": role}


def build(item: dict[str, Any], assets: dict[str, Any]) -> dict[str, Any]:
    mode, name = item["mode"], item["name"]
    if mode == "design":
        segments = item["segments"]
        description, prompt = item["desc"], item["prompt"]
        copy, step = COPY_STYLE, f"Creating {name}"
    elif mode == "replace":
        segments = [
            text("Replace the person in "),
            image("ref"),
            text(" with "),
            image("photo"),
            text(f", {KEEP}."),
        ]
        description = "Puts you in place of the person in the picture, keeping its style, lighting and setting."
        prompt = "Replace the person in the reference image with the person in the photo, keeping its pose, lighting and background"
        copy, step = COPY_REPLACE, f"Placing you in {name}"
    elif mode == "restyle":
        what = item["what"]
        segments = [
            text("Turn "),
            image("photo"),
            text(f" into {what}, in the style of "),
            image("ref"),
            text(", keeping the person's face and likeness."),
        ]
        description = f"Turns your photo into {what}."
        prompt = f"Turn the photo into {what}, in the style of the reference, keeping the person's likeness"
        copy, step = COPY_STYLE, f"Applying {name}"
    else:
        before, after = item["segs"]
        segments = [text(before), image("photo"), text(after), image("ref"), text(".")]
        description, prompt = item["desc"], item["prompt"]
        copy, step = (
            (COPY_REPLACE if item["cat"] == "step-into" else COPY_STYLE),
            f"Applying {name}",
        )
    template: dict[str, Any] = {
        "generatingStep": step,
        "copy": copy,
        "ideas": [{"label": name[:40].rstrip(), "isTemplate": True, "segments": segments}],
    }
    if item.get("inputs"):
        template["inputs"] = item["inputs"]
    if item.get("copy"):
        template["copy"] = item["copy"]
    if item.get("referenceRole"):
        template["referenceRole"] = item["referenceRole"]
    elif mode == "replace" or item["cat"] == "step-into":
        template["referenceRole"] = "scene"
    style: dict[str, Any] = {
        "id": item["id"],
        "name": name,
        "description": description[:200],
        "prompt": prompt[:400],
        "creditCost": 20,
        "pro": False,
        "template": template,
        "assets": {k: {"path": v["path"], "sha256": v["sha256"]} for k, v in assets.items()},
    }
    if item.get("tags"):
        style["tags"] = item["tags"]
    if mode == "design":
        needed = [c for c in template_spec.capabilities_used_by(template) if c != "blank@1"]
        if needed:
            style["requires"] = needed
    return style


def parse() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("plan", type=Path)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--actor", default="template-import")
    parser.add_argument(
        "--limit", type=int, default=0, help="stop after this many new templates (0 = all)"
    )
    return parser.parse_args()


def run(args: argparse.Namespace) -> int:
    plan = json.loads(args.plan.read_text())
    headers = {"Authorization": f"Bearer {args.token}", "X-Admin-Actor": args.actor}
    api = httpx.Client(
        base_url=args.base_url.rstrip("/") + "/v1/admin", headers=headers, timeout=60
    )

    def catalogue() -> dict[str, Any]:
        response = api.get("/templates", params={"links": 0})
        response.raise_for_status()
        return response.json()  # type: ignore[no-any-return]

    view = catalogue()
    generation = view["generation"]
    have_categories = {c["id"] for c in view["categories"]}
    have_styles = {s["id"] for c in view["categories"] for s in c["styles"]}

    for category in plan["categories"]:
        if category["id"] in have_categories:
            continue
        response = api.put(
            f"/categories/{category['id']}",
            json={"category": category, "expected_generation": generation, "position": "end"},
        )
        if response.status_code != 200:
            print(
                f"category {category['id']}: {response.status_code} {response.text}",
                file=sys.stderr,
            )
            return 1
        generation = response.json()["generation"]

    added = skipped = failed = 0
    for item in plan["items"]:
        if item["id"] in have_styles:
            skipped += 1
            continue
        if args.limit and added >= args.limit:
            break
        picture = Path(item["file"])
        upload = api.post(
            "/templates/assets",
            json={
                "filename": picture.name,
                "content_base64": base64.b64encode(picture.read_bytes()).decode(),
                "make_card": True,
            },
        )
        if upload.status_code != 201:
            print(f"{item['id']}: upload {upload.status_code} {upload.text[:200]}", file=sys.stderr)
            failed += 1
            continue
        style = build(item, upload.json())
        response = api.put(
            f"/templates/{style['id']}",
            json={
                "style": style,
                "expected_generation": generation,
                "position": "end",
                "category_id": item["cat"],
            },
        )
        if response.status_code != 200:
            print(
                f"{item['id']}: save {response.status_code} {response.text[:300]}", file=sys.stderr
            )
            failed += 1
            continue
        generation = response.json()["generation"]
        added += 1
        print(f"added {item['id']}")
    print(f"done: {added} added, {skipped} already there, {failed} failed")
    return 1 if failed else 0


def with_retries() -> int:
    """A dropped connection leaves the catalogue in a known state (every save is
    atomic), so start the pass again: it skips what is already there."""
    args = parse()
    for attempt in range(1, 7):
        try:
            return run(args)
        except httpx.TransportError as exc:
            print(
                f"connection problem ({type(exc).__name__}); retrying ({attempt}/6)",
                file=sys.stderr,
            )
            time.sleep(3 * attempt)
    return 1


if __name__ == "__main__":
    raise SystemExit(with_retries())
