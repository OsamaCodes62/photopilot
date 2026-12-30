"""The mock `ImageEditorProvider`, deliberately outside `app/`.

plan/06-milestone-2-backend.md §3.4. Isolation is not cosmetic: a mock inside
`app/providers/` is one careless import away from being reachable in
production, and a mock that is reachable in production serves fake edits while
debiting real credits. Living in `testing/` means the production image can
simply not ship the directory, and `app/providers/registry.py` is the single
place allowed to import this module — inside a function body, never at module
scope.

What this file is *not* is a placeholder rectangle. Four properties are load
bearing, and each one exists because something downstream is otherwise
untestable:

* **Seeded from `request_id`**, so a replay of the same idempotency key
  produces the same delay and byte-identical pixels — which is the only way to
  assert that the idempotent-replay path returns the stored result rather than
  quietly regenerating.
* **A genuinely different image** — the design's own golden-hour recipe applied
  to the *actual* source, sharing its constants with
  mobile/src/ai/goldenHour.ts so the client mock and the server mock agree. The
  before/after comparator, the version rail and the export path all need two
  visibly different photographs before they mean anything.
* **Dimensions that are not the source's.** A real provider returns its own
  canonical grid for the requested aspect and size, so the geometry
  normalisation downstream must be exercised in mock mode too — otherwise it
  ships untested and fails the first time a real call comes back.
* **Imperfect mask adherence** (ADR-002 §Consequences). A stub that respects
  the mask exactly designs the UI against behaviour the real model does not
  have; the effect here bleeds a little outside the painted region and leaves a
  little of it untouched inside, because that is what the user will see.
"""

from __future__ import annotations

import asyncio
import hashlib
import io
import itertools
import math
import random
import time
from typing import Final

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

from app.config import Settings
from app.logging import get_logger, prompt_fingerprint
from app.providers.base import (
    AspectRatio,
    ImageEditRequest,
    ImageEditResult,
    ImageSize,
    MaskImage,
    MaskSpec,
    SourceImage,
)
from app.providers.errors import ProviderError, ProviderFailure

_log = get_logger("photopilot.provider.mock")

# --------------------------------------------------------------------- timing

#: ADR-003 row 12, which supersedes 05 Step 14's `uniform(1.5, 4.0)`. One
#: distribution and one env var name (`PHOTOPILOT_MOCK_SPEED`) on both sides of
#: the wire, so "it felt slower on the server" is never a real observation.
_DELAY_RANGE_S: Final = (4.0, 8.0)
#: 06 §3.4 — 4K costs a real provider materially more wall clock, and the
#: client's own timeout ceiling has to survive it.
_DELAY_RANGE_4K_S: Final = (9.0, 18.0)
#: The client's `#slow` multiplier (mobile/src/ai/mockService.ts).
_SLOW_MULTIPLIER: Final = 3.0

#: 06 §3.4's stage schedule, as fractions of the job's own delay. Published as
#: module constants rather than consumed here because `edit()` has no stage
#: callback by design (ADR-003 row 3: a callback cannot survive a process
#: restart) — the job runner owns the stage column, and it cannot import this
#: module. Recorded so the two schedules can be compared by eye.
STAGE_1_FRACTION: Final = 0.32
STAGE_2_FRACTION: Final = 0.68

# ---------------------------------------------------------- failure injection

#: Spelled exactly as mobile/src/ai/failureInjection.ts spells them, because
#: the token is typed by a human into the prompt field on a real device: QA
#: reaches the error screen and its refund pill without a rebuild, and the same
#: string has to work whether the app is talking to its own in-process mock or
#: to this one. `#fail-rate` and `#fail-quota` are 06 §3.4's additions — the
#: client's local mock ignores them, which costs nothing, since an unrecognised
#: token is just prompt text.
_MAGIC_TOKENS: Final[dict[str, ProviderFailure]] = {
    "#fail-timeout": ProviderFailure.TIMEOUT,
    "#fail-safety": ProviderFailure.CONTENT_BLOCKED,
    "#fail-rate": ProviderFailure.RATE_LIMITED,
    "#fail-quota": ProviderFailure.QUOTA_EXHAUSTED,
}
_SLOW_TOKEN: Final = "#slow"  # noqa: S105 — a magic prompt token, not a credential

#: Mirrors the client's RETRYABLE table (mobile/src/ai/mockService.ts) so a
#: mocked failure produces the same retry affordance the real one would.
_RETRYABLE: Final[dict[ProviderFailure, bool]] = {
    ProviderFailure.TIMEOUT: True,
    ProviderFailure.RATE_LIMITED: True,
    ProviderFailure.QUOTA_EXHAUSTED: False,
    ProviderFailure.CONTENT_BLOCKED: False,
    ProviderFailure.INVALID_REQUEST: False,
    ProviderFailure.BAD_RESPONSE: True,
    ProviderFailure.UNAVAILABLE: True,
}

# ------------------------------------------------------------ output geometry

#: A plausible canonical grid per aspect at the 1K tier: multiples of 16, near
#: enough to the nominal ratio to look right and never exactly equal to a
#: phone's own sensor dimensions. The point is not the specific numbers, it is
#: that they are the *provider's* numbers rather than the request's — the same
#: property a real image model has, and the reason the normalisation step
#: downstream exists at all.
_CANONICAL_1K: Final[dict[AspectRatio, tuple[int, int]]] = {
    "1:1": (1024, 1024),
    "3:2": (1248, 832),
    "2:3": (832, 1248),
    "4:3": (1184, 864),
    "3:4": (864, 1184),
    "5:4": (1152, 896),
    "4:5": (896, 1152),
    "16:9": (1376, 768),
    "9:16": (768, 1376),
    "21:9": (1584, 672),
}
_SIZE_FACTOR: Final[dict[ImageSize, float]] = {
    "512px": 0.5,
    "1K": 1.0,
    "2K": 2.0,
    "4K": 4.0,
}

_JPEG_QUALITY: Final = 90
"""The client's mock encodes at 90 (mobile/src/ai/renderGoldenHour.ts); a
difference here would show up as a file-size discrepancy between the two mocks
and be mistaken for a real one."""

# ------------------------------------------------- the golden-hour transform
# Constants below are copied from mobile/src/ai/goldenHour.ts verbatim. They
# are duplicated rather than shared because the two runtimes cannot share a
# module; the failure mode of a silent drift is that the mock's "after" image
# differs between M1 and M2 and somebody spends a day looking for a colour bug
# in the pipeline. Any change to one file is a change to both.

_SATURATE: Final = 1.16
_CONTRAST: Final = 1.06
_BRIGHTNESS: Final = 1.02
_SEPIA: Final = 0.1

#: `linear-gradient(180deg, ...)` at `multiply`, layer opacity 0.92. Stops end
#: at 0.6 and the shader clamps, so the bottom 40% of the frame is untouched.
_MULTIPLY_STOPS: Final[tuple[tuple[float, tuple[int, int, int], float], ...]] = (
    (0.00, (255, 170, 74), 1.00),
    (0.24, (255, 146, 71), 1.00),
    (0.45, (255, 168, 108), 0.44),
    (0.60, (255, 168, 108), 0.00),
)
_MULTIPLY_OPACITY: Final = 0.92

#: `radial-gradient(..., at 74% 18%)` at `screen`. CSS's farthest-corner sizing
#: has no single-number Skia equivalent, so goldenHour.ts approximates it as a
#: fraction of the image diagonal; the same approximation is used here.
_SCREEN_CENTER: Final = (0.74, 0.18)
_SCREEN_COLOR: Final = (255, 226, 164)
_SCREEN_ALPHA: Final = 0.6
_SCREEN_DIAGONAL_FRAC: Final = 0.54

#: The radial is smooth by construction, so it is generated small and scaled
#: up. At 4096 px the difference is invisible and the saving is most of the
#: render budget.
_RADIAL_WORK_EDGE: Final = 256

# ------------------------------------------------------- mask imperfection

_MASK_FEATHER_FRAC: Final = 0.012
"""Gaussian radius as a fraction of the long edge — the soft boundary a
diffusion model produces, not the hard cut a stencil produces."""
_MASK_BLEED_GAIN: Final = 1.35
"""Applied after the feather, so the blurred tail re-thresholds *outward*: the
effect reaches a little past where the user painted."""
_MASK_HOLE_COUNT: Final = (2, 4)
_MASK_HOLE_RADIUS_FRAC: Final = (0.05, 0.12)
"""Radius as a fraction of the painted region's shorter side. These leave a
little of the request unfulfilled inside the mask, which is the behaviour the
'try again' affordance in the editor is actually for."""


class MockImageGenerationProvider:
    """ADR-003 row 4 keeps the brief's name for this class deliberately, even
    though the interface it satisfies is `ImageEditorProvider` — the name is
    load bearing in the brief and renaming it would silently orphan the
    reference.

    Everything configurable arrives as `Settings`; this module never reads
    `os.environ`, so a test can construct a provider with an explicit
    `Settings(...)` and get exactly that behaviour rather than whatever the
    developer's shell happens to export.
    """

    name: str = "mock"

    def __init__(self, settings: Settings) -> None:
        self._speed = settings.mock_speed
        self._injection_allowed = settings.env != "production"
        self._failure_kind = _parse_failure_kind(settings.mock_failure_kind)
        # A kind with no rate would otherwise be inert, and somebody who
        # exports only PHOTOPILOT_MOCK_FAILURE_KIND has unambiguously asked for
        # that failure. Each lever therefore works on its own.
        if self._failure_kind is not None and settings.mock_failure_rate == 0.0:
            self._failure_rate = 1.0
        else:
            self._failure_rate = settings.mock_failure_rate

    async def health(self) -> bool:
        return True

    async def edit(self, request: ImageEditRequest) -> ImageEditResult:
        # 06 §3.4's seed, verbatim. `random.Random` accepts bytes and derives
        # the state from them without touching `hash()`, so this is stable
        # across processes and across PYTHONHASHSEED — which `hash(str)` is
        # not, and which is the whole point of seeding at all.
        rng = random.Random(hashlib.sha256(request.request_id.encode()).digest())

        magic = self._detect_magic(request.user_intent)
        delay_s = self._delay_s(rng, request.image_size, slow=magic.slow)
        rolled = self._roll_failure(rng)
        forced = magic.failure or rolled

        _log.info(
            "provider.mock.start",
            request_id=request.request_id,
            prompt_len=len(request.user_intent),
            prompt_fp=prompt_fingerprint(request.user_intent),
            image_size=request.image_size,
            aspect_ratio=request.aspect_ratio,
            masked=request.mask is not None,
            delay_ms=int(delay_s * 1000),
            injected_failure=forced.value if forced else None,
        )

        started = time.monotonic()
        await asyncio.sleep(delay_s)

        if forced is not None:
            # The sleep happens first even for a failure: a provider error that
            # returns instantly never exercises the poll loop, the job-row
            # transition or the refund that follows them.
            raise ProviderError(
                forced,
                retryable=_RETRYABLE[forced],
                detail=f"mock provider injected {forced.value}",
            )

        target = _canonical_size(request.aspect_ratio, request.image_size, request.source)
        image = await asyncio.to_thread(
            _render,
            request.source.data,
            target,
            request.mask,
            request.source.width,
            request.source.height,
            rng,
        )
        latency_ms = int((time.monotonic() - started) * 1000)

        _log.info(
            "provider.mock.done",
            request_id=request.request_id,
            width=target[0],
            height=target[1],
            bytes=len(image),
            provider_latency_ms=latency_ms,
        )
        # `synthid` is a `Literal[True]` on the result and the mock embeds no
        # watermark, so this one field is a lie the type system requires. It is
        # the right lie: the paywall copy in §4.4 depends on every result being
        # watermarked, and a mock that reported `False` would let a "no
        # watermark" export path ship having only ever been tested against a
        # value production never produces.
        return ImageEditResult(
            image=image,
            mime_type="image/jpeg",
            width=target[0],
            height=target[1],
            provider_latency_ms=latency_ms,
        )

    # ------------------------------------------------------------- internals

    def _delay_s(self, rng: random.Random, image_size: ImageSize, *, slow: bool) -> float:
        low, high = _DELAY_RANGE_4K_S if image_size == "4K" else _DELAY_RANGE_S
        seconds = rng.uniform(low, high) * self._speed
        return seconds * (_SLOW_MULTIPLIER if slow else 1.0)

    def _roll_failure(self, rng: random.Random) -> ProviderFailure | None:
        """Drawn unconditionally so the RNG advances the same way whether or
        not injection is enabled — otherwise the same `request_id` would give
        different pixels in CI and on a developer's machine."""
        roll = rng.random()
        if not self._injection_allowed or roll >= self._failure_rate:
            return None
        return self._failure_kind or ProviderFailure.UNAVAILABLE

    def _detect_magic(self, user_intent: str) -> _Magic:
        if not self._injection_allowed:
            return _Magic(None, slow=False)
        failure: ProviderFailure | None = None
        for token, kind in _MAGIC_TOKENS.items():
            if token in user_intent:
                failure = kind
                break
        return _Magic(failure, slow=_SLOW_TOKEN in user_intent)


class _Magic:
    __slots__ = ("failure", "slow")

    def __init__(self, failure: ProviderFailure | None, *, slow: bool) -> None:
        self.failure = failure
        self.slow = slow


def _parse_failure_kind(raw: str | None) -> ProviderFailure | None:
    """A typo in `PHOTOPILOT_MOCK_FAILURE_KIND` is a boot crash, not a silently
    healthy provider — the setting exists precisely because somebody is trying
    to see a failure, and never seeing one is the worst possible answer."""
    if raw is None:
        return None
    try:
        return ProviderFailure(raw)
    except ValueError:
        known = ", ".join(k.value for k in ProviderFailure)
        raise ValueError(f"unknown mock_failure_kind {raw!r}; expected one of: {known}") from None


# --------------------------------------------------------------- output size


def _canonical_size(
    aspect_ratio: AspectRatio,
    image_size: ImageSize,
    source: SourceImage,
) -> tuple[int, int]:
    base_w, base_h = _CANONICAL_1K[aspect_ratio]
    factor = _SIZE_FACTOR[image_size]
    width = _round16(base_w * factor)
    height = _round16(base_h * factor)
    if (width, height) == (source.width, source.height):
        # Effectively unreachable — the grid is a multiple of 16 and a phone's
        # sensor is not — but the invariant "the provider's dimensions are not
        # the request's" is worth holding by construction rather than by luck,
        # since a test that accidentally matched would pass while asserting
        # nothing.
        width, height = width - 16, height - 16
    return width, height


def _round16(value: float) -> int:
    return max(16, round(value / 16.0) * 16)


# ------------------------------------------------------------- the transform


def golden_hour_matrix() -> list[float]:
    """`saturate(1.16) contrast(1.06) brightness(1.02) sepia(.1)`, composed in
    that order into one 4x5 matrix.

    Composing rather than applying four times matters: CSS clamps between
    filter functions and a single matrix clamps once. goldenHour.ts composes,
    so this composes, and the two agree on the highlights.
    """
    result = _saturate_matrix(_SATURATE)
    result = _compose(_contrast_matrix(_CONTRAST), result)
    result = _compose(_brightness_matrix(_BRIGHTNESS), result)
    return _compose(_sepia_matrix(_SEPIA), result)


def _identity_matrix() -> list[float]:
    return [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0]


def _saturate_matrix(s: float) -> list[float]:
    lum_r, lum_g, lum_b = 0.2126, 0.7152, 0.0722
    return [
        lum_r + (1 - lum_r) * s, lum_g * (1 - s), lum_b * (1 - s), 0, 0,
        lum_r * (1 - s), lum_g + (1 - lum_g) * s, lum_b * (1 - s), 0, 0,
        lum_r * (1 - s), lum_g * (1 - s), lum_b + (1 - lum_b) * s, 0, 0,
        0, 0, 0, 1, 0,
    ]  # fmt: skip


def _contrast_matrix(c: float) -> list[float]:
    offset = 0.5 * (1 - c)
    return [
        c, 0, 0, 0, offset,
        0, c, 0, 0, offset,
        0, 0, c, 0, offset,
        0, 0, 0, 1, 0,
    ]  # fmt: skip


def _brightness_matrix(b: float) -> list[float]:
    return [b, 0, 0, 0, 0, 0, b, 0, 0, 0, 0, 0, b, 0, 0, 0, 0, 0, 1, 0]


def _sepia_matrix(amount: float) -> list[float]:
    full = [
        0.393, 0.769, 0.189, 0, 0,
        0.349, 0.686, 0.168, 0, 0,
        0.272, 0.534, 0.131, 0, 0,
        0, 0, 0, 1, 0,
    ]  # fmt: skip
    identity = _identity_matrix()
    return [identity[i] + (v - identity[i]) * amount for i, v in enumerate(full)]


def _compose(a: list[float], b: list[float]) -> list[float]:
    """Applies `b`'s transform, then `a`'s — goldenHour.ts's convention, which
    is in turn the convention of the client's own colorMatrix.ts."""
    result = [0.0] * 20
    for row in range(4):
        for col in range(5):
            total = 0.0
            for k in range(4):
                total += a[row * 5 + k] * b[k * 5 + col]
            if col == 4:
                total += a[row * 5 + 4]
            result[row * 5 + col] = total
    return result


def _pillow_matrix() -> tuple[float, ...]:
    """The RGB rows of the composed matrix as Pillow's 12-tuple.

    Pillow's offset column is in 0-255 units where Skia's fifth column is
    normalised, hence the x255 — the single most likely place for this port to
    go wrong, and it fails as a barely-visible brightness shift rather than as
    an error.
    """
    m = golden_hour_matrix()
    out: list[float] = []
    for row in range(3):
        out.extend((m[row * 5], m[row * 5 + 1], m[row * 5 + 2], m[row * 5 + 4] * 255.0))
    return tuple(out)


def _gradient_sample(t: float) -> tuple[tuple[int, int, int], float]:
    """Colour and alpha at `t` along the multiply gradient, clamped at both
    ends — Skia's `TileMode.Clamp`, and the reason the stop list can stop at
    0.6 and leave the bottom of the frame alone.

    Interpolated unpremultiplied, which is Skia's default and differs from
    CSS's premultiplied interpolation. goldenHour.ts is a Skia consumer, so
    Skia's convention is the one that keeps the two mocks matching.
    """
    if t <= _MULTIPLY_STOPS[0][0]:
        _, color, alpha = _MULTIPLY_STOPS[0]
        return color, alpha
    for (t0, c0, a0), (t1, c1, a1) in itertools.pairwise(_MULTIPLY_STOPS):
        if t <= t1:
            span = t1 - t0
            f = 0.0 if span == 0 else (t - t0) / span
            color = (
                round(c0[0] + (c1[0] - c0[0]) * f),
                round(c0[1] + (c1[1] - c0[1]) * f),
                round(c0[2] + (c1[2] - c0[2]) * f),
            )
            return color, a0 + (a1 - a0) * f
    _, color, alpha = _MULTIPLY_STOPS[-1]
    return color, alpha


def _multiply_layer(width: int, height: int) -> Image.Image:
    """The multiply overlay pre-flattened into a plain multiplicand.

    A separable blend against an opaque destination reduces to
    `out = dst * (1 - a + a*src)`, so the whole overlay collapses to one image
    that `ImageChops.multiply` can consume — no alpha compositing, no
    intermediate RGBA buffer at full resolution.
    """
    column = bytearray(3 * height)
    for y in range(height):
        color, alpha = _gradient_sample((y + 0.5) / height)
        a = alpha * _MULTIPLY_OPACITY
        for ch in range(3):
            column[y * 3 + ch] = round(255.0 * (1.0 - a + a * color[ch] / 255.0))
    strip = Image.frombytes("RGB", (1, height), bytes(column))
    return strip.resize((width, height), Image.Resampling.NEAREST)


def _screen_layer(width: int, height: int) -> Image.Image:
    """The screen radial pre-flattened the same way.

    `screen(dst, a*src)` is algebraically identical to compositing the radial
    with alpha `a` in screen mode over an opaque destination, so again one
    image and one ImageChops call.
    """
    work_w = max(2, min(width, _RADIAL_WORK_EDGE))
    work_h = max(2, min(height, _RADIAL_WORK_EDGE))
    cx = _SCREEN_CENTER[0] * work_w
    cy = _SCREEN_CENTER[1] * work_h
    radius = math.hypot(work_w, work_h) * _SCREEN_DIAGONAL_FRAC
    gray = bytearray(work_w * work_h)
    for y in range(work_h):
        dy = (y + 0.5) - cy
        row = y * work_w
        for x in range(work_w):
            dx = (x + 0.5) - cx
            t = min(1.0, math.hypot(dx, dy) / radius)
            gray[row + x] = round(255.0 * _SCREEN_ALPHA * (1.0 - t))
    small = Image.frombytes("L", (work_w, work_h), bytes(gray))
    factor = small.resize((width, height), Image.Resampling.BILINEAR)
    solid = Image.new("RGB", (width, height), _SCREEN_COLOR)
    return ImageChops.multiply(solid, Image.merge("RGB", (factor, factor, factor)))


def _golden_hour(image: Image.Image) -> Image.Image:
    width, height = image.size
    out = image.convert("RGB", _pillow_matrix())
    out = ImageChops.multiply(out, _multiply_layer(width, height))
    return ImageChops.screen(out, _screen_layer(width, height))


# -------------------------------------------------------------------- render


def _cover_box(
    src_w: int, src_h: int, target_w: int, target_h: int
) -> tuple[float, float, float, float]:
    """The centred crop that fills the provider's aspect.

    A real provider composes to the aspect it was asked for; it does not
    letterbox and it does not stretch. The client picks the aspect nearest the
    source, so this crop is normally a percent or two.
    """
    target_ratio = target_w / target_h
    if src_w / src_h > target_ratio:
        crop_w = src_h * target_ratio
        left = (src_w - crop_w) / 2.0
        return (left, 0.0, left + crop_w, float(src_h))
    crop_h = src_w / target_ratio
    top = (src_h - crop_h) / 2.0
    return (0.0, top, float(src_w), top + crop_h)


def _render(
    source_bytes: bytes,
    target: tuple[int, int],
    mask: MaskSpec | None,
    src_w: int,
    src_h: int,
    rng: random.Random,
) -> bytes:
    """Runs on a worker thread: Pillow is C code that holds the GIL for long
    enough to stall every other in-flight poll if it runs on the loop."""
    target_w, target_h = target
    with Image.open(io.BytesIO(source_bytes)) as opened:
        source = ImageOps.exif_transpose(opened).convert("RGB")
    if source.size != (src_w, src_h):
        # The request's declared dimensions are the ones the mask coordinates
        # were captured against, so they are authoritative here even when the
        # bytes disagree — an EXIF-rotated upload that was never normalised
        # would otherwise put every stroke on the wrong axis, silently.
        source = source.resize((src_w, src_h), Image.Resampling.LANCZOS)
    box = _cover_box(src_w, src_h, target_w, target_h)
    base = source.resize((target_w, target_h), Image.Resampling.LANCZOS, box=box)
    edited = _golden_hour(base)

    if mask is not None:
        coverage = _mask_coverage(mask, base.size, box, src_w, src_h, rng)
        if coverage is not None:
            edited = Image.composite(edited, base, coverage)

    buffer = io.BytesIO()
    edited.save(buffer, format="JPEG", quality=_JPEG_QUALITY)
    return buffer.getvalue()


def _mask_coverage(
    mask: MaskSpec,
    size: tuple[int, int],
    box: tuple[float, float, float, float],
    src_w: int,
    src_h: int,
    rng: random.Random,
) -> Image.Image | None:
    """The painted region, rendered at output resolution and then deliberately
    degraded. Returns `None` when nothing survives — an all-erase mask — in
    which case the caller edits the whole frame, which is what a real provider
    given an empty mask would do.
    """
    coverage = (
        _resample_rendered(mask.rendered, size, box)
        if mask.rendered is not None
        else _rasterise_strokes(mask, size, box, src_w, src_h)
    )
    if coverage.getbbox() is None:
        return None
    return _imperfect(coverage, rng)


def _resample_rendered(
    rendered: MaskImage, size: tuple[int, int], box: tuple[float, float, float, float]
) -> Image.Image:
    """A client that rasterises its own mask gets it used verbatim — ADR-002's
    whole point is that a mask-aware provider needs no client change. The mask
    arrives at the source's pixel dimensions (base.py's `MaskImage`), so the
    same crop box the pixels went through applies to it unchanged."""
    with Image.open(io.BytesIO(rendered.data)) as opened:
        gray = opened.convert("L")
    return gray.resize(size, Image.Resampling.BILINEAR, box=box)


def _rasterise_strokes(
    mask: MaskSpec,
    size: tuple[int, int],
    box: tuple[float, float, float, float],
    src_w: int,
    src_h: int,
) -> Image.Image:
    """Strokes -> coverage, in the one coordinate system the wire does not
    carry.

    `pts` are normalised against the *displayed stage*, and the stage's pixel
    width is not in the request — only `transform`, which is offsets in source
    pixels plus a display->source scale. The stage's width in source pixels is
    recoverable anyway: the contain-fit rendered image spans the source's full
    width and the letterbox pads both sides, so it is `src_w + 2*offset_x`.
    That is exactly `displayWidth * scale` in
    mobile/src/imaging/maskGeometry.ts's `denormalizeToSource`, which is the
    factor that function multiplies by, so this reproduces it without needing
    the stage size.

    `r` is a diameter as a fraction of stage WIDTH (see base.py's `Stroke`), so
    it scales by the same factor.
    """
    left, top, right, _bottom = box
    stage_w_src = src_w + 2.0 * mask.transform.offset_x
    stage_h_src = src_h + 2.0 * mask.transform.offset_y
    to_out = size[0] / (right - left)

    coverage = Image.new("L", size, 0)
    draw = ImageDraw.Draw(coverage)
    for stroke in mask.strokes:
        value = 0 if stroke.erase else 255
        width_px = max(1.0, stroke.r * stage_w_src * to_out)
        points = [
            (
                (nx * stage_w_src - mask.transform.offset_x - left) * to_out,
                (ny * stage_h_src - mask.transform.offset_y - top) * to_out,
            )
            for nx, ny in stroke.pts
        ]
        if len(points) > 1:
            draw.line(points, fill=value, width=max(1, round(width_px)), joint="curve")
        # Round caps. The client paints with a round SkPaint cap; Pillow's
        # polyline is butt-capped, so both ends come up half a brush short, and
        # a single-sample tap draws nothing at all. `joint="curve"` already
        # covers the interior joins, so two discs per stroke is enough —
        # one per sample would be up to 1.6M draw calls at the schema's limits.
        radius = width_px / 2.0
        for px, py in (points[0], points[-1]):
            draw.ellipse((px - radius, py - radius, px + radius, py + radius), fill=value)
    return coverage


def _imperfect(coverage: Image.Image, rng: random.Random) -> Image.Image:
    """ADR-002 §Consequences: the mock simulates *imperfect* adherence.

    Two distinct errors, because they have different consequences in the UI. A
    feathered, gained edge bleeds the effect outside what the user painted —
    the reason the editor needs an undo that is cheaper than a regenerate. Soft
    holes inside leave part of the request unfulfilled — the reason 'try again'
    exists at all. A stub that did neither would let both affordances ship
    untested.
    """
    long_edge = max(coverage.size)
    feathered = coverage.filter(ImageFilter.GaussianBlur(long_edge * _MASK_FEATHER_FRAC))
    bled = feathered.point(lambda v: min(255, int(v * _MASK_BLEED_GAIN)))

    bbox = bled.getbbox()
    if bbox is None:  # pragma: no cover — the caller already rejected empties
        return bled
    x0, y0, x1, y1 = bbox
    shorter = max(1, min(x1 - x0, y1 - y0))
    holes = Image.new("L", bled.size, 255)
    hole_draw = ImageDraw.Draw(holes)
    for _ in range(rng.randint(*_MASK_HOLE_COUNT)):
        r = shorter * rng.uniform(*_MASK_HOLE_RADIUS_FRAC)
        cx = rng.uniform(x0, x1)
        cy = rng.uniform(y0, y1)
        hole_draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=0)
    holes = holes.filter(ImageFilter.GaussianBlur(max(1.0, shorter * 0.02)))
    return ImageChops.multiply(bled, holes)
