"""Re-uploads the pictures of templates whose reference is WebP, so the server
stores each reference as a JPEG (the edit API takes JPEG and PNG only).

    uv run python scripts/convert_references.py PLAN.json [PLAN.json ...] \\
        --base-url https://... --token ...

Each PLAN.json is one `import_templates.py` used: its items name the source
picture (`file`) of every template id. For each template in the catalogue whose
reference path ends in .webp and that is named in a plan, the picture is
uploaded again (the admin API now converts a WebP reference to JPEG), and the
template is saved in place with the new reference; its position, category and
card are kept. Safe to repeat: a template that already has a JPEG is skipped.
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


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plans", nargs="+", type=Path)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--actor", default="convert-references")
    args = parser.parse_args()

    files: dict[str, str] = {}
    for plan in args.plans:
        for item in json.loads(plan.read_text())["items"]:
            files[item["id"]] = item["file"]

    api = httpx.Client(
        base_url=args.base_url.rstrip("/") + "/v1/admin",
        headers={"Authorization": f"Bearer {args.token}", "X-Admin-Actor": args.actor},
        timeout=120,
    )

    def call(method: str, url: str, **kw: Any) -> httpx.Response:
        for attempt in range(1, 7):
            try:
                return api.request(method, url, **kw)
            except httpx.TransportError as exc:
                print(f"connection problem ({type(exc).__name__}); retrying ({attempt}/6)")
                time.sleep(2 * attempt)
        raise SystemExit("giving up: the backend is not answering")

    def catalogue() -> dict[str, Any]:
        response = call("GET", "/templates", params={"links": 0})
        response.raise_for_status()
        return response.json()  # type: ignore[no-any-return]

    view = catalogue()
    todo: list[dict[str, Any]] = []
    unmapped = 0
    for category in view["categories"]:
        for style in category["styles"]:
            if not style["assets"]["reference"]["path"].lower().endswith(".webp"):
                continue
            if style["id"] in files:
                todo.append(style)
            else:
                unmapped += 1
    print(f"{len(todo)} templates to convert; {unmapped} WebP references have no source file")

    converted = failed = 0
    generation = view["generation"]
    for style in todo:
        picture = Path(files[style["id"]])
        if not picture.exists():
            print(f"{style['id']}: source picture is missing: {picture}", file=sys.stderr)
            failed += 1
            continue
        upload = call(
            "POST",
            "/templates/assets",
            json={
                "filename": picture.name,
                "content_base64": base64.b64encode(picture.read_bytes()).decode(),
                "make_card": False,
            },
        )
        if upload.status_code != 201:
            print(
                f"{style['id']}: upload {upload.status_code} {upload.text[:160]}", file=sys.stderr
            )
            failed += 1
            continue
        reference = upload.json()["reference"]
        if not reference["path"].lower().endswith((".jpg", ".png")):
            print(f"{style['id']}: server kept {reference['path']}", file=sys.stderr)
            failed += 1
            continue
        style["assets"]["reference"] = {"path": reference["path"], "sha256": reference["sha256"]}
        saved = call(
            "PUT",
            f"/templates/{style['id']}",
            json={"style": style, "expected_generation": generation, "position": "keep"},
        )
        if saved.status_code == 409:  # someone else saved: take the new generation, try once more
            generation = catalogue()["generation"]
            saved = call(
                "PUT",
                f"/templates/{style['id']}",
                json={"style": style, "expected_generation": generation, "position": "keep"},
            )
        if saved.status_code != 200:
            print(f"{style['id']}: save {saved.status_code} {saved.text[:200]}", file=sys.stderr)
            failed += 1
            continue
        generation = saved.json()["generation"]
        converted += 1
        if converted % 25 == 0:
            print(f"{converted} converted…", flush=True)
    print(f"done: {converted} converted, {failed} failed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
