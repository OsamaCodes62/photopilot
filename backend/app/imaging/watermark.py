"""The free tier's visible PhotoPilot mark.

plan/06-milestone-2-backend.md §8.2: "`{marked|clean}` is chosen from the
**server-side** entitlement at export time. If the client applied the free-tier
watermark, a patched client simply would not." That sentence is the entire
reason this module exists on the server rather than in the export sheet.

**This is not SynthID.** §4.4: every image the Gemini 3.1 image models return
carries an invisible, non-disableable SynthID watermark that survives resize,
crop, recompression and screenshot-and-reupload — including on the paid,
"no watermark" export. `ImageEditResult.synthid` is `Literal[True]` to keep that
fact in the type system. What this module draws is the *visible* PhotoPilot
mark, which is the only thing the paywall copy "Full-resolution exports, no
watermark" can honestly be read to mean.

**The mark is the brand lockup** — the P and the "PhotoPilot" wordmark — as a
white silhouette (`assets/watermark.png`, cut from the logo artwork in
`mobile/assets/brand/`). ADR-003 §C5's missing watermark asset, landed: until
it existed this drew the word in Pillow's own font, and `_draw_wordmark` was
kept as the one seam to swap. It still scales off the long edge, still sits
bottom-right, and still rides on a blurred shadow, so nothing about where or
how visibly a free export is marked has changed — only what the mark is.
"""

from __future__ import annotations

from functools import cache
from importlib.resources import files
from io import BytesIO
from typing import Final

from PIL import Image, ImageFilter

from app.imaging.geometry import encode_jpeg

#: Everything scales off the long edge so the mark occupies the same fraction
#: of a 192 px card and a 4032 px export, and so a portrait and a landscape
#: version of the same photo are marked identically. The lockup's height is
#: about the old wordmark's cap-plus-descender height, so it covers the same
#: amount of photo.
_HEIGHT_FRACTION: Final = 0.032
_INSET_FRACTION: Final = 0.030
_MIN_HEIGHT_PX: Final = 12

#: White at ~78%, over a blurred black shadow: the mark has to stay legible on
#: a bright sky and stay unobtrusive on a dark interior, and a single flat
#: colour cannot do both on its own.
_MARK_ALPHA: Final = 199
_SHADOW_ALPHA: Final = 165


def apply_mark(image_bytes: bytes) -> bytes:
    """Burn the visible mark into the bottom-right corner and re-encode.

    Bottom-right because it is the corner a phone camera is least likely to have
    put a face in, and because it is where the design's own export preview
    leaves room.
    """
    with Image.open(BytesIO(image_bytes)) as opened:
        base = opened.convert("RGB")

    marked = base.convert("RGBA")
    marked.alpha_composite(_draw_wordmark(base.size))
    return encode_jpeg(marked)


@cache
def _artwork() -> Image.Image:
    """The white lockup, decoded once per process."""
    data = files("app.imaging").joinpath("assets/watermark.png").read_bytes()
    with Image.open(BytesIO(data)) as opened:
        return opened.convert("RGBA")


def _draw_wordmark(size: tuple[int, int]) -> Image.Image:
    """The mark as its own RGBA layer: the lockup at the mark's opacity over
    a blurred black copy of itself, inset from the bottom-right corner."""
    width, height = size
    long_edge = max(width, height)
    mark_h = max(_MIN_HEIGHT_PX, round(long_edge * _HEIGHT_FRACTION))
    inset = round(long_edge * _INSET_FRACTION)

    art = _artwork()
    mark_w = max(1, round(art.width * mark_h / art.height))
    mark = art.resize((mark_w, mark_h), Image.Resampling.LANCZOS)
    alpha = mark.getchannel("A")
    origin = (width - inset - mark_w, height - inset - mark_h)

    shadow = Image.new("RGBA", size, (0, 0, 0, 0))
    offset = max(1, round(mark_h * 0.05))
    shadow_alpha = alpha.point(lambda v: v * _SHADOW_ALPHA // 255)
    shadow.paste(
        Image.new("RGBA", mark.size, (0, 0, 0, 255)),
        (origin[0] + offset, origin[1] + offset),
        shadow_alpha,
    )
    shadow = shadow.filter(ImageFilter.GaussianBlur(max(1.0, mark_h * 0.08)))

    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    layer.alpha_composite(shadow)
    face = Image.new("RGBA", mark.size, (255, 255, 255, 0))
    face.putalpha(alpha.point(lambda v: v * _MARK_ALPHA // 255))
    layer.alpha_composite(face, origin)
    return layer
