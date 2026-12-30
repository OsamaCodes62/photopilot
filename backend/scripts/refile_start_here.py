# ruff: noqa: E501
"""Moves the templates out of the "Start here" category into categories that
describe them, and tags each into the others it also fits.

    uv run python scripts/refile_start_here.py --base-url http://127.0.0.1:8001 --token ...          # dry run
    uv run python scripts/refile_start_here.py --base-url https://... --token ... --apply

Works on whatever catalogue --base-url names (test the testing backend first).
Every category it files into must already exist. Templates it does not know
are left where they are, and "Start here" is deleted only once it is empty.
The mapping is the app's own (mobile/src/domain/styleCatalog.ts PLACEMENT).
"""

from __future__ import annotations

import argparse
import sys
from typing import Any

import httpx

# template id -> (category, tags); every category is one the catalogue already has
PLACEMENT: dict[str, tuple[str, list[str]]] = {
    "character-swap": ("step-into", []),
    "skyline-perch": ("step-into", ["street-lifestyle"]),
    "grad-tungtung": ("step-into", ["turn-into"]),
    "french-afternoon": ("street-lifestyle", ["step-into"]),
    "one-percent": ("step-into", ["d-social"]),
    "big-head": ("turn-into", ["illustration-art"]),
    "hamster-y2k": ("turn-into", ["d-social"]),
    "trainer-card": ("turn-into", ["d-social", "illustration-art"]),
    "retro-badge": ("turn-into", ["d-social"]),
    "paper-doll": ("illustration-art", ["turn-into"]),
    "crayon-canyon": ("illustration-art", ["step-into"]),
    "sketchbook-adoration": ("illustration-art", []),
    "sketch-journal": ("illustration-art", ["d-social"]),
    "post-cull": ("d-social", ["d-photos"]),
    "marked-up": ("d-social", []),
    "my-space": ("d-social", ["illustration-art"]),
    "photo-stack": ("d-photos", ["d-social"]),
    "profile-breakout": ("d-social", ["step-into"]),
    "rooftop-banner": ("d-social", ["step-into"]),
    "soft-film": ("d-photos", []),
    "rainbow-portrait": ("d-photos", ["bold-surreal"]),
    "chrome-stars": ("bold-surreal", ["d-photos"]),
    "fluted-glass": ("d-photos", []),
}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--actor", default="refile-start-here")
    parser.add_argument("--apply", action="store_true", help="write the changes (default: dry run)")
    args = parser.parse_args()

    api = httpx.Client(
        base_url=args.base_url.rstrip("/") + "/v1/admin",
        headers={"Authorization": f"Bearer {args.token}", "X-Admin-Actor": args.actor},
        timeout=60,
    )

    def view() -> dict[str, Any]:
        response = api.get("/templates", params={"links": 0})
        response.raise_for_status()
        return response.json()  # type: ignore[no-any-return]

    def check(response: httpx.Response, what: str) -> dict[str, Any]:
        if response.status_code != 200:
            print(f"{what}: {response.status_code} {response.text[:300]}", file=sys.stderr)
            raise SystemExit(1)
        return response.json()  # type: ignore[no-any-return]

    current = view()
    generation = current["generation"]
    existing = current["categories"]
    have = {c["id"] for c in existing}
    needed = {c for c, _ in PLACEMENT.values()} | {t for _, ts in PLACEMENT.values() for t in ts}
    if needed - have:
        print(f"the catalogue has no category {sorted(needed - have)}", file=sys.stderr)
        return 1
    resolved = {c: c for c in needed}

    by_id = {s["id"]: (c["id"], s) for c in existing for s in c["styles"]}
    for style_id, (category, tags) in PLACEMENT.items():
        if style_id not in by_id:
            print(f"skip {style_id}: not in the catalogue")
            continue
        _, style = by_id[style_id]
        target = resolved[category]
        wanted_tags = [resolved[t] for t in tags]
        print(f"{style_id} -> {target}  tags {wanted_tags}")
        if not args.apply:
            continue
        body = {
            "style": {**style, "tags": wanted_tags},
            "expected_generation": generation,
            "position": "end",
            "category_id": target,
        }
        generation = check(api.put(f"/templates/{style_id}", json=body), style_id)["generation"]

    if args.apply:
        left = next((c for c in view()["categories"] if c["id"] == "start-here"), None)
        if left is not None and not left["styles"]:
            response = api.delete(
                "/categories/start-here", params={"expected_generation": generation}
            )
            if response.status_code == 200:
                print("deleted the empty Start here category")
            else:
                print(f"start-here: {response.status_code} {response.text[:200]}", file=sys.stderr)
        elif left is not None:
            print(f'"Start here" still has {len(left["styles"])} other templates; left in place')
    else:
        print("dry run: nothing changed (add --apply)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
