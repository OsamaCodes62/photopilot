# ruff: noqa: E501, RUF001
"""Turns design templates whose picture has no person in it into text-only templates.

    uv run python scripts/text_only_posters.py --base-url https://... --token ...          # dry run
    uv run python scripts/text_only_posters.py --base-url https://... --token ... --apply

The listed templates (scripts/text_only_ids.json — chosen by looking at each
reference picture) asked for a photo of a person the poster does not have. Each
becomes a template whose reference IS the picture ("referenceIsPhoto"): the
user is asked only for the poster's words, prefilled from what the template's
own sentence says (`{{NAME}}: value` pairs, `【NAME】` variables and quoted
text), and the model rewrites that text in the picture and changes nothing
else. A template with no words to find gets one free-text field.

Works on whatever catalogue --base-url names (testing first). Templates that
are not in the list, or are already text-only, are left alone.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path
from typing import Any

import httpx

IDS = json.loads((Path(__file__).parent / "text_only_ids.json").read_text())
MAX_FIELDS = 6
MAX_QUOTED = 4  # a prompt with more quoted strings than this describes several posters
MAX_VALUE = 80

COPY = {
    "refTitle": "Choose the poster",
    "refSub": "Replaces the poster you removed. Its words are the ones you change.",
    "photoTitle": "Choose the poster",
    "photoSub": "Replaces Photo 1 you removed. This is the poster whose words are rewritten.",
    "bothSub": "You removed the poster. Pick the one whose words you want to change.",
    "refNeed": "a poster",
}
INTRO = ", rewrite the words on the poster as given below, keeping the layout, typography style, colours, imagery and everything else exactly as it is."
FALLBACK_DEFAULT = "keep the current wording"


def sentence_text(style: dict[str, Any]) -> str:
    segments = style["template"]["ideas"][0]["segments"]
    return "".join(s.get("text", "") for s in segments if s.get("kind") == "text")


def pretty(key: str) -> str:
    return re.sub(r"\s+", " ", key.replace("_", " ").strip()).title()


def clean(value: str) -> str:
    return re.sub(r"\s+", " ", value).strip(" \t:：-·")


def find_fields(text: str) -> list[tuple[str, str]]:
    """(label, current value) pairs found in a template's sentence."""
    found: list[tuple[str, str]] = []

    def add(label: str, value: str) -> None:
        value = clean(value)
        if 1 < len(value) <= MAX_VALUE and all(value != v for _, v in found):
            found.append((label, value))

    # {{BRAND_NAME}}: SUNSPREAD{{SLOGAN}}: Made for slow mornings
    for m in re.finditer(r"\{\{\s*([A-Za-z][\w ]*?)\s*\}\}\s*[:：]\s*([^\n{【]+)", text):
        add(pretty(m.group(1)), m.group(2))
    # 【NEW BRAND / EVENT NAME】 … and later a "NEW BRAND / EVENT NAME: STUDIO FORM" line
    for m in re.finditer(r"【\s*([^】]+?)\s*】", text):
        key = m.group(1)
        line = re.search(rf"^\s*{re.escape(key)}\s*[:：]\s*(.+)$", text, re.MULTILINE)
        if line:
            add(pretty(key.lower()), line.group(1))
    if found:
        return found[:MAX_FIELDS]
    # Quoted words: “NEW SEASON” / "Poster text" / 「…」
    for m in re.finditer(rf"[“\"「『]([^”\"」』\n]{{2,{MAX_VALUE}}})[”\"」』]", text):
        add("Main text" if not found else f"Text {len(found) + 1}", m.group(1))
    return found[:MAX_QUOTED]


def build_template(style: dict[str, Any]) -> dict[str, Any]:
    name = style["name"]
    fields = find_fields(sentence_text(style))
    segments: list[dict[str, Any]] = [
        {"kind": "text", "text": "In "},
        {"kind": "image", "role": "photo"},
        {"kind": "text", "text": INTRO},
    ]
    if not fields:
        fields = [("Poster text", FALLBACK_DEFAULT)]
    used: set[str] = set()
    for label, value in fields:
        key = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_") or "text"
        while key in used:
            key += "_2"
        used.add(key)
        segments.append({"kind": "text", "text": f"\n{label}: "})
        segments.append({"kind": "blank", "key": key, "placeholder": label, "defaultValue": value})
    return {
        "referenceIsPhoto": True,
        "generatingStep": f"Creating {name}",
        "copy": COPY,
        "ideas": [{"label": name[:40].rstrip(), "isTemplate": True, "segments": segments}],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--actor", default="text-only-posters")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--report", type=Path, help="write what was derived to this JSON file")
    args = parser.parse_args()

    api = httpx.Client(
        base_url=args.base_url.rstrip("/") + "/v1/admin",
        headers={"Authorization": f"Bearer {args.token}", "X-Admin-Actor": args.actor},
        timeout=90,
        transport=httpx.HTTPTransport(retries=5),
    )

    def call(method: str, url: str, **kw: Any) -> httpx.Response:
        for attempt in range(6):
            try:
                return api.request(method, url, **kw)
            except httpx.TransportError:
                time.sleep(2 + attempt * 2)
        raise SystemExit(f"{method} {url}: no answer")

    view = call("GET", "/templates", params={"links": 0}).json()
    generation = view["generation"]
    where = {s["id"]: (c["id"], s) for c in view["categories"] for s in c["styles"]}
    report: dict[str, Any] = {}
    done = skipped = failed = 0
    for style_id in IDS:
        if style_id not in where:
            print(f"skip {style_id}: not in the catalogue")
            skipped += 1
            continue
        category, style = where[style_id]
        if style["template"].get("referenceIsPhoto"):
            skipped += 1
            continue
        template = build_template(style)
        fields = [s for s in template["ideas"][0]["segments"] if s["kind"] == "blank"]
        report[style_id] = {f["placeholder"]: f["defaultValue"] for f in fields}
        print(
            f"{style_id}: "
            + "; ".join(f"{f['placeholder']}={f['defaultValue'][:30]!r}" for f in fields)
        )
        if not args.apply:
            continue
        body = {
            "style": {**style, "template": template},
            "expected_generation": generation,
            "position": "keep",
            "category_id": category,
        }
        response = call("PUT", f"/templates/{style_id}", json=body)
        if response.status_code != 200:
            print(f"  {style_id}: {response.status_code} {response.text[:300]}", file=sys.stderr)
            failed += 1
            if response.status_code == 409:
                generation = call("GET", "/templates", params={"links": 0}).json()["generation"]
            continue
        generation = response.json()["generation"]
        done += 1
    if args.report:
        args.report.write_text(json.dumps(report, indent=1, ensure_ascii=False))
    print(
        f"{'changed' if args.apply else 'would change'} {done if args.apply else len(report)}; skipped {skipped}; failed {failed}"
    )
    if not args.apply:
        print("dry run: nothing changed (add --apply)")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
