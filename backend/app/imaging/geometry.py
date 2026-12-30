"""Pixel geometry: what a photo really is, and what shape it must be stored in.

plan/06-milestone-2-backend.md §4.3, §7.1 row 5, §8.2, ADR-003 rows 6 and 9.

**The size table is the point of this module.** §4.3 advertises exports of
1536x2048 and 3024x4032, which are 3:4, while the stage and every reference
asset are 2:3 — a contradiction the plan records as a blocker. §13 decision 1
resolves it as *source aspect, long-edge target*, and nobody objected, so that
is what ships: `EXPORT_LONG_EDGE` and `DERIVATIVE_LONG_EDGE` below are the only
place any of those numbers exist. Whichever way the aspect question is finally
settled, it is a one-file change here.

The other half of §4.3 is that the provider's output geometry does not reliably
track its input — a 2048x1024 request has been reported returning 1472x704. The
before/after slider clips one version over another in the same box, so a
version whose dimensions differ from its project's is a silently wrong divider
and a jumping version rail. `normalise_to_source_aspect` is therefore not a
nicety; it is what makes every version in a project dimensionally identical.
"""

from __future__ import annotations

from io import BytesIO
from math import log2
from typing import Final, Literal, get_args

from PIL import Image

from app.providers.base import AspectRatio
from app.providers.errors import ProviderError, ProviderFailure

ExportQuality = Literal["standard", "high"]
DerivativeKind = Literal["thumb", "card"]

#: §13 decision 1. Long edge in pixels; the short edge follows the source's own
#: aspect. The design's 3:4 pairs are deliberately not implemented — see the
#: module docstring.
EXPORT_LONG_EDGE: Final[dict[ExportQuality, int]] = {"standard": 2048, "high": 4032}

#: ADR-003 row 6: exactly two derivatives, and the server emits the same two
#: sizes the client does. `06` §8.2's single 512 px `thumb.jpg` is superseded.
DERIVATIVE_LONG_EDGE: Final[dict[DerivativeKind, int]] = {"thumb": 192, "card": 640}

#: Everything this service writes is JPEG at one quality, so a version and its
#: export never differ by an encoder setting nobody remembers choosing.
JPEG_QUALITY: Final = 92

_ASPECT_VALUE: Final[dict[AspectRatio, float]] = {
    "1:1": 1.0,
    "3:2": 3 / 2,
    "2:3": 2 / 3,
    "3:4": 3 / 4,
    "4:3": 4 / 3,
    "4:5": 4 / 5,
    "5:4": 5 / 4,
    "9:16": 9 / 16,
    "16:9": 16 / 9,
    "21:9": 21 / 9,
}

if set(_ASPECT_VALUE) != set(get_args(AspectRatio)):  # pragma: no cover - import guard
    raise RuntimeError("_ASPECT_VALUE is out of step with providers.base.AspectRatio")

_HEIF_BRANDS: Final = frozenset(
    {b"heic", b"heix", b"heim", b"heis", b"hevc", b"hevx", b"hevm", b"hevs", b"mif1", b"msf1"}
)


def probe_dimensions(data: bytes) -> tuple[int, int]:
    """Dimensions without paying for a decode.

    `Image.open` parses the header and stops; the pixels are only read when
    something touches them. That matters here because this runs on
    attacker-supplied bytes before any size check has passed (§7.1 row 5) — a
    full decode of a 200 MB "image" is the memory exhaustion the check exists
    to prevent.
    """
    with Image.open(BytesIO(data)) as image:
        width, height = image.size
    return int(width), int(height)


def sniff_mime(data: bytes) -> str | None:
    """The format the bytes actually are, not the one the client declared.

    §7.1 row 5 re-validates the upload at commit time and never trusts the
    declaration, so this reads magic bytes rather than asking Pillow — Pillow
    has no HEIC decoder without a plugin, and "the header says HEIC" is a
    different question from "Pillow can open it". Returns None for anything
    outside the allowlist; the caller turns that into `invalid_request`.
    """
    if data[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    # An ISO base media file. The brand at bytes 8..12 is what separates HEIC
    # from MP4 and from AVIF, which is a different codec on the same container.
    if len(data) >= 12 and data[4:8] == b"ftyp" and data[8:12] in _HEIF_BRANDS:
        return "image/heic"
    return None


def nearest_aspect_label(width: int, height: int) -> AspectRatio:
    """The closest of the provider's ten labels to a source's true aspect.

    `response_format.aspect_ratio` has to be one of the ten; the source is
    whatever the user's camera produced. Hard-coding "2:3" here would quietly
    reshape every photograph that is not the reference asset, which is the
    §4.3 failure this module exists to prevent. Distance is measured in log
    space so that 3:2 and 2:3 are equidistant from 1:1 — in linear space the
    portrait labels bunch up below 1.0 and the landscape ones spread out.
    """
    if width <= 0 or height <= 0:
        raise ValueError("degenerate source dimensions")
    target = width / height
    log_target = log2(target)
    return min(_ASPECT_VALUE, key=lambda label: abs(log2(_ASPECT_VALUE[label]) - log_target))


def normalise_to_source_aspect(image_bytes: bytes, target_width: int, target_height: int) -> bytes:
    """Force a returned image to exactly the project's stored dimensions.

    Centre-crop, never letterbox. §4.3 offers both; bars are not an option here
    because the result is stored as *the user's photograph* and later exported
    and saved to their camera roll — black bands inside a personal photo are a
    defect the user would have to discover themselves. A crop loses edge
    content, which is visible and honest.

    A result that is grossly the wrong size is not croppable back into
    something truthful, so it raises rather than storing a version that makes
    the before/after slider lie.
    """
    if target_width <= 0 or target_height <= 0:
        raise ValueError("degenerate target dimensions")

    with Image.open(BytesIO(image_bytes)) as opened:
        image = opened.convert("RGB")

    width, height = image.size
    if width <= 0 or height <= 0:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail="zero-area image",
        )
    if width * 2 < target_width or height * 2 < target_height:
        raise ProviderError(
            ProviderFailure.BAD_RESPONSE,
            retryable=False,
            detail=f"got {width}x{height} for a {target_width}x{target_height} target",
        )

    target_aspect = target_width / target_height
    if width / height > target_aspect:
        crop_width = max(1, round(height * target_aspect))
        crop_height = height
    else:
        crop_width = width
        crop_height = max(1, round(width / target_aspect))
    left = (width - crop_width) // 2
    top = (height - crop_height) // 2
    cropped = image.crop((left, top, left + crop_width, top + crop_height))

    if cropped.size != (target_width, target_height):
        cropped = cropped.resize((target_width, target_height), Image.Resampling.LANCZOS)
    return encode_jpeg(cropped)


def derive(image_bytes: bytes, long_edge: int) -> bytes:
    """A downscaled JPEG, for the two derivatives and the two export sizes.

    Never upscales: a 640 px `card.jpg` grown out of a 400 px source is bigger
    bytes carrying no more detail, and an export sold as "full resolution"
    must not be an interpolated fiction.
    """
    if long_edge <= 0:
        raise ValueError("long_edge must be positive")

    with Image.open(BytesIO(image_bytes)) as opened:
        image = opened.convert("RGB")

    width, height = image.size
    source_long_edge = max(width, height)
    if source_long_edge > long_edge:
        ratio = long_edge / source_long_edge
        image = image.resize(
            (max(1, round(width * ratio)), max(1, round(height * ratio))),
            Image.Resampling.LANCZOS,
        )
    return encode_jpeg(image)


def encode_jpeg(image: Image.Image, quality: int = JPEG_QUALITY) -> bytes:
    buffer = BytesIO()
    image.convert("RGB").save(buffer, format="JPEG", quality=quality, optimize=True)
    return buffer.getvalue()


# `estimated_cost_usd` used to live here (§7.1 row 4's pre-call spend-ceiling
# estimate). ADR-004 supersedes it: `app.providers.catalog.ModelProfile.cost_usd`
# is the same formula, generalised to every routable model rather than only
# Gemini's — see `model_router.choose`, which is what `services/edits.py`
# calls instead now.
