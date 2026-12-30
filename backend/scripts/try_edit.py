# ruff: noqa: ASYNC240
"""Runs template sentences through the backend's own prompt builder and Gemini
provider: `uv run python try_edit.py RUNS.json OUT_DIR`.
RUNS.json: [{"id", "input", "intent"}]; writes OUT_DIR/<id>.jpg and prints timing."""

import asyncio
import io
import json
import sys
import time
from pathlib import Path

from PIL import Image, ImageOps

from app.config import Settings
from app.providers.base import ImageEditRequest, SourceImage
from app.providers.gemini import GeminiImageEditorProvider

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


def nearest(w, h):
    r = w / h
    return min(RATIOS, key=lambda k: abs(RATIOS[k] - r))


async def main():
    runs = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    s = Settings()
    provider = GeminiImageEditorProvider(
        api_key=s.gemini_api_key.get_secret_value(),
        model=s.gemini_model,
        timeout_s=180,
        store=False,
    )
    sem = asyncio.Semaphore(2)

    async def one(r):
        im = ImageOps.exif_transpose(Image.open(r["input"])).convert("RGB")
        im.thumbnail((1536, 1536))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=92)
        req = ImageEditRequest(
            request_id=r["id"],
            user_intent=r["intent"],
            source=SourceImage(
                data=buf.getvalue(), mime_type="image/jpeg", width=im.width, height=im.height
            ),
            aspect_ratio=nearest(im.width, im.height),
            image_size="1K",
        )
        async with sem:
            t = time.monotonic()
            try:
                res = await provider.edit(req)
            except Exception as exc:
                print(f"{r['id']}: FAILED {type(exc).__name__} {str(exc)[:200]}")
                return
        Image.open(io.BytesIO(res.image)).convert("RGB").save(out / f"{r['id']}.jpg", quality=92)
        print(f"{r['id']}: ok {time.monotonic() - t:.0f}s {Image.open(io.BytesIO(res.image)).size}")

    await asyncio.gather(*(one(r) for r in runs))
    await provider.aclose()


asyncio.run(main())
