"""Runs couple templates through the real prompt builder and Gemini, with two
test photos, and writes each result next to the inputs for review.

    uv run python scripts/couple_templates/try_couple.py PLAN.json OUT_DIR \\
        --you YOU.jpg --partner PARTNER.jpg [--ids id1,id2] [--where right]

The request is built the way the app builds it: photo 1 is "you", the
template's reference picture is image 2 and the partner's photo is image 3,
with the "couple" reference role. Needs the testing environment's variables
(`set -a; source .env.testing; set +a`).
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import re
import sys
import time
from pathlib import Path

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from app.config import Settings
from app.providers.base import ImageEditRequest, SourceImage
from app.providers.gemini import GeminiImageEditorProvider
from app.services.template_spec import IMAGE_SLOT, compose_text

RATIOS = {
    "1:1": 1,
    "3:2": 1.5,
    "2:3": 2 / 3,
    "3:4": 0.75,
    "4:3": 4 / 3,
    "4:5": 0.8,
    "5:4": 1.25,
    "9:16": 9 / 16,
    "16:9": 16 / 9,
}


def nearest(width: int, height: int) -> str:
    ratio = width / height
    return min(RATIOS, key=lambda k: abs(RATIOS[k] - ratio))


def jpeg(path: Path, limit: int = 1536) -> tuple[bytes, int, int]:
    image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    image.thumbnail((limit, limit))
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=92)
    return buffer.getvalue(), image.width, image.height


def intent_for(item: dict, where: str | None, wear: str | None = None) -> str:
    inputs = item["inputs"]
    values: dict[str, str] = {}
    if where:
        values["where"] = where
    for spec in inputs:
        if spec["kind"] == "choice" and spec["key"] == "who":
            # "You wear": the option whose words match `wear` (else the first).
            options = [o["value"] for o in spec["options"]]
            matching = [o for o in options if wear and re.search(wear, o)]
            values["who"] = (matching or options)[0]
    text = compose_text(item["segments"], values, inputs)
    # What the app sends: "@Photo N" becomes "image K" (you = 1, reference = 2, partner = 3).
    return re.sub(r"@Photo (\d)", lambda m: f"image {m.group(1)}", text)


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("plan", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--you", type=Path, required=True)
    parser.add_argument("--partner", type=Path, required=True)
    parser.add_argument("--ids", default="")
    parser.add_argument(
        "--where", default=None, help='e.g. "on the right" (default: the template default)'
    )
    parser.add_argument(
        "--wear", default=None, help='regex for the "You wear" option to pick, e.g. "gown|dress"'
    )
    parser.add_argument("--parallel", type=int, default=3)
    parser.add_argument("--tag", default="")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    plan = json.loads(args.plan.read_text())
    wanted = set(filter(None, args.ids.split(",")))
    items = [i for i in plan["items"] if not wanted or i["id"] in wanted]
    you, you_w, you_h = jpeg(args.you)
    partner, p_w, p_h = jpeg(args.partner)
    settings = Settings()
    assert settings.gemini_api_key is not None
    provider = GeminiImageEditorProvider(
        api_key=settings.gemini_api_key.get_secret_value(),
        model=settings.gemini_model,
        timeout_s=180,
        store=False,
    )
    gate = asyncio.Semaphore(args.parallel)
    assert IMAGE_SLOT["partner"] == 3

    async def one(item: dict) -> None:
        reference, r_w, r_h = jpeg(Path(item["file"]))
        request = ImageEditRequest(
            request_id=f"{item['id']}{args.tag}",
            user_intent=intent_for(item, args.where, args.wear),
            source=SourceImage(data=you, mime_type="image/jpeg", width=you_w, height=you_h),
            references=(
                SourceImage(data=reference, mime_type="image/jpeg", width=r_w, height=r_h),
                SourceImage(data=partner, mime_type="image/jpeg", width=p_w, height=p_h),
            ),
            reference_role="couple",
            aspect_ratio=nearest(you_w, you_h),  # the project's shape, as in the app
            image_size="1K",
        )
        async with gate:
            started = time.monotonic()
            for attempt in (1, 2):
                try:
                    result = await provider.edit(request)
                    break
                except Exception as exc:  # a provider hiccup: one more try
                    if attempt == 2:
                        print(f"{item['id']}: FAILED {type(exc).__name__} {str(exc)[:120]}")
                        return
        Image.open(io.BytesIO(result.image)).convert("RGB").save(
            args.out / f"{item['id']}{args.tag}.jpg", quality=92
        )
        print(f"{item['id']}: ok {time.monotonic() - started:.0f}s", flush=True)

    await asyncio.gather(*(one(i) for i in items))
    await provider.aclose()


asyncio.run(main())
