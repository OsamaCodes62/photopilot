"""Replaying the client's brush at source resolution.

plan/06-milestone-2-backend.md §5.2, §5.3 and ADR-002. The server's job here is
narrow and unforgiving: reproduce **the region the user actually saw painted**,
in source pixels. Every function below is a restatement of something in
mobile/src/imaging/maskGeometry.ts or mobile/src/imaging/MaskCanvas.tsx, and
where the plan and the shipped client disagree the client wins, because the
client is what the user looked at.

§5.2's own code sample is broken as written — it reads `MaskSpec.src_offset` /
`src_scale` as a pair of per-axis scales applied *before* multiplying by the
image size, with a plus sign on the offset. `DisplayToSourceTransform` is one
uniform scale and the offset subtracts; see the derivation on
`denormalise_point`. Do not restore that arithmetic.
"""

from __future__ import annotations

from io import BytesIO
from math import sqrt
from typing import Final

from PIL import Image, ImageChops, ImageDraw

from app.logging import get_logger
from app.providers.base import DisplayToSourceTransform, MaskSpec, SourceImage, Stroke

#: §5.2. Pure magenta, not the UI's ember #C25A2E: ember is a plausible skin,
#: sunset or wood colour and would be ambiguous inside a photograph. The
#: overlay colour is a server-side detail with no relationship to what the user
#: saw while painting.
MARK_RGBA: Final = (255, 0, 255, 200)

_COVERED: Final = 255

#: Target spacing, in source pixels, when flattening the client's quadratics.
_CURVE_SAMPLE_PX: Final = 2.0
_MAX_SAMPLES_PER_SEGMENT: Final = 24

#: A round join is only stamped where omitting it would leave a notch deeper
#: than this, in source pixels. See `_stamp_polyline`.
_JOIN_GAP_PX: Final = 0.5

_log = get_logger(__name__)


def denormalise_point(
    nx: float,
    ny: float,
    transform: DisplayToSourceTransform,
    source_width: int,
    source_height: int,
) -> tuple[float, float]:
    """One normalised stroke point -> source pixels.

    The derivation, because a sign error here is invisible on a 2:3 test photo
    and wrong on every other one (§5.3).

    `computeDisplayToSourceTransform` produces, for a contain-fit stage:

        containScale = min(displayW / sourceW, displayH / sourceH)
        letterboxX   = (displayW - sourceW * containScale) / 2
        scale        = 1 / containScale            # display px -> source px
        offsetX      = letterboxX * scale          # the padding, in SOURCE px

    and `denormalizeToSource` is

        source_x = nx * displayW * scale - offsetX     # MINUS

    The server never receives displayW/displayH, and does not need them:

        displayW * scale = (sourceW * containScale + 2 * letterboxX) * scale
                         = sourceW + 2 * offsetX

    so the whole transform collapses to the source's own dimensions plus the
    padding it is embedded in:

        source_x = nx * (sourceW + 2 * offsetX) - offsetX
        source_y = ny * (sourceH + 2 * offsetY) - offsetY

    The invariant that catches a flipped sign, for any padding at all:

        >>> t = DisplayToSourceTransform(offset_x=137.5, offset_y=0.0, scale=2.0)
        >>> denormalise_point(0.5, 0.5, t, 800, 1200)
        (400.0, 600.0)

    A plus sign passes every square-aspect fixture and shifts the mask by twice
    the letterbox on everything else.
    """
    source_x = nx * (source_width + 2 * transform.offset_x) - transform.offset_x
    source_y = ny * (source_height + 2 * transform.offset_y) - transform.offset_y
    return source_x, source_y


def stroke_width_px(
    stroke: Stroke, transform: DisplayToSourceTransform, source_width: int
) -> float:
    """The painted band's **diameter** in source pixels.

    MaskCanvas.tsx paints `strokeWidth={stroke.r * width}` against the stage
    width, so `r` is a full band width even though the client constant is
    called BRUSH_RADII and 04 §2 describes it as a radius. The Stroke docstring
    in app/providers/base.py records the disagreement and the reasoning; the
    short version is that reading `r` as a radius marks four times the area the
    user watched appear under their finger.

    The stage width in source pixels is `source_width + 2 * offset_x`, by the
    same collapse as `denormalise_point`.
    """
    return stroke.r * (source_width + 2 * transform.offset_x)


def render_coverage(mask: MaskSpec, source_width: int, source_height: int) -> Image.Image:
    """The painted region at source resolution: mode "L", white (255) = covered.

    Erase strokes replay **in order** and subtract, rather than painting black:
    the client composites them `BlendMode.DstOut` inside an isolated layer
    (MaskCanvas.tsx), which is `result = dst * (1 - src_alpha)`. Painting black
    would give the same answer only for a stroke that never crosses an unpainted
    region, which is not the stroke a user draws when they are tidying an edge.

    Strokes are batched into runs of the same blend mode. Within a run the
    order does not matter — both compositing operations are monotone in the
    binary coverage this produces — so a hundred paint strokes cost one
    scratch layer instead of a hundred.
    """
    coverage = Image.new("L", (source_width, source_height), 0)
    for erase, run in _runs(mask.strokes):
        stamp = Image.new("L", (source_width, source_height), 0)
        draw = ImageDraw.Draw(stamp)
        for stroke in run:
            polyline = _stroke_polyline(stroke, mask.transform, source_width, source_height)
            _stamp_polyline(draw, polyline, stroke_width_px(stroke, mask.transform, source_width))
        if erase:
            coverage = ImageChops.multiply(coverage, ImageChops.invert(stamp))
        else:
            coverage = ImageChops.lighter(coverage, stamp)
    return coverage


def render_mask_png(mask: MaskSpec, source_width: int, source_height: int) -> bytes:
    """The coverage as the 8-bit L PNG `MaskImage` documents.

    Nothing in Milestone 2 consumes this — the Gemini path needs a marked
    reference photo, not a mask (ADR-002). It exists because a future
    `MaskInpaintingProvider` consumes exactly this with no client change, and
    because it is the artefact the mask tests can assert against directly.
    """
    buffer = BytesIO()
    render_coverage(mask, source_width, source_height).save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def render_marked_reference(source: SourceImage, mask: MaskSpec) -> bytes:
    """The second of §5.2's two reference images: the photo with the region burned in.

    This is **not** a mask image. Nano Banana 2 has no mask parameter (ADR-002),
    so the strategy is to show the model the same photograph twice, once with a
    flat magenta region on it, and say so in the prompt. Calling it a mask in a
    log line or a commit message is the false-capability claim ADR-002 exists to
    prevent.

    When the client sends `mask.rendered`, those bytes are the coverage: ADR-002
    §4 makes the editor the owner of the mask, and re-deriving it here from the
    strokes would mean the region the server marks is not provably the region
    the user was shown. Dimensions are checked because a mismatched rasterisation
    is worse than no rasterisation — it would be stretched over the photo.
    """
    with Image.open(BytesIO(source.data)) as opened:
        base = opened.convert("RGB")
    width, height = base.size

    coverage = _rendered_coverage(mask, width, height)
    if coverage is None:
        coverage = render_coverage(mask, width, height)

    overlay = Image.new("RGB", (width, height), MARK_RGBA[:3])
    alpha = coverage.point(lambda value: value * MARK_RGBA[3] // 255)
    marked = base.copy()
    marked.paste(overlay, (0, 0), alpha)

    buffer = BytesIO()
    marked.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def render_alpha_mask_png(mask: MaskSpec, source_width: int, source_height: int) -> bytes:
    """The coverage as an RGBA PNG in the *alpha* convention a native
    mask-aware inpainting API expects — transparent (alpha 0) where the
    brush covers, opaque (alpha 255) everywhere else.

    [ADR-004](../../../plan/decisions/ADR-004-multi-provider-model-router.md):
    unlike Gemini, OpenAI's Images edit endpoint documents a real `mask`
    parameter ("transparent pixels indicate where the image should be
    edited") — this is the "future `MaskInpaintingProvider`" this module's
    own docstring already anticipated, arriving via a different adapter
    rather than a Gemini API change. `render_mask_png`'s convention (L-mode,
    white=covered) is the wrong polarity for that parameter, so this
    function inverts it into alpha rather than duplicating the rasterisation
    logic. Prefers the client's own `mask.rendered` exactly as
    `render_marked_reference` does, so a client that starts rasterising its
    own mask gets it honoured verbatim here too.
    """
    coverage = _rendered_coverage(mask, source_width, source_height)
    if coverage is None:
        coverage = render_coverage(mask, source_width, source_height)

    rgba = Image.new("RGBA", (source_width, source_height), (0, 0, 0, 255))
    rgba.putalpha(ImageChops.invert(coverage))
    buffer = BytesIO()
    rgba.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def mask_bbox_normalised(
    mask: MaskSpec, source_width: int, source_height: int
) -> tuple[float, float, float, float] | None:
    """The covered region as (left, top, right, bottom) in 0..1, or None if empty.

    §5.2's plain-language region hint is built from this. Semantic masking
    through text is what the model is actually trained for, so the hint is not a
    consolation prize for the missing mask parameter — it is the part of the
    request the model is most likely to obey.
    """
    box = render_coverage(mask, source_width, source_height).getbbox()
    if box is None:
        return None
    left, top, right, bottom = box
    return (
        left / source_width,
        top / source_height,
        right / source_width,
        bottom / source_height,
    )


# ----------------------------------------------------------------- internals


def _rendered_coverage(mask: MaskSpec, width: int, height: int) -> Image.Image | None:
    if mask.rendered is None:
        return None
    if (mask.rendered.width, mask.rendered.height) != (width, height):
        _log.warning(
            "mask.rendered_dimension_mismatch",
            declared_width=mask.rendered.width,
            declared_height=mask.rendered.height,
            source_width=width,
            source_height=height,
        )
        return None
    try:
        with Image.open(BytesIO(mask.rendered.data)) as opened:
            coverage = opened.convert("L")
    except OSError:
        _log.warning("mask.rendered_undecodable")
        return None
    if coverage.size != (width, height):
        _log.warning(
            "mask.rendered_dimension_mismatch",
            decoded_width=coverage.size[0],
            decoded_height=coverage.size[1],
            source_width=width,
            source_height=height,
        )
        return None
    return coverage


def _runs(strokes: list[Stroke]) -> list[tuple[bool, list[Stroke]]]:
    runs: list[tuple[bool, list[Stroke]]] = []
    for stroke in strokes:
        if runs and runs[-1][0] is stroke.erase:
            runs[-1][1].append(stroke)
        else:
            runs.append((stroke.erase, [stroke]))
    return runs


def _stroke_polyline(
    stroke: Stroke,
    transform: DisplayToSourceTransform,
    source_width: int,
    source_height: int,
) -> list[tuple[float, float]]:
    """Flatten one stroke's smoothed path into a dense source-pixel polyline.

    `computeSmoothPathCommands` draws quadratics whose control points are the
    raw samples and whose endpoints are the midpoints between them, so the
    curve never passes through the raw points at all — it passes *near* them,
    inside the corner they turn. Joining the raw points with straight segments
    instead would put the band on the outside of every corner the user rounded,
    which on a tight scribble is a visibly different region. So the quadratics
    are sampled rather than approximated.

    A single-point stroke becomes the client's near-zero-length segment, which
    a round cap renders as a dot — the same trick as design/icons/errorMark.tsx.
    """
    points = [
        denormalise_point(nx, ny, transform, source_width, source_height) for nx, ny in stroke.pts
    ]
    if len(points) == 1:
        x, y = points[0]
        return [(x, y), (x + 0.01, y)]

    polyline: list[tuple[float, float]] = [points[0]]
    current = points[0]
    for index in range(1, len(points) - 1):
        control = points[index]
        following = points[index + 1]
        end = ((control[0] + following[0]) / 2, (control[1] + following[1]) / 2)
        polyline.extend(_sample_quadratic(current, control, end))
        current = end
    polyline.append(points[-1])
    return polyline


def _sample_quadratic(
    start: tuple[float, float],
    control: tuple[float, float],
    end: tuple[float, float],
) -> list[tuple[float, float]]:
    """Points on B(t) for t in (0, 1], spaced ~`_CURVE_SAMPLE_PX` apart.

    The control polygon's length bounds the arc length from above, which is the
    cheap estimate that matters: it never under-samples. On the dense sample
    streams a real finger produces, consecutive midpoints are a pixel or two
    apart and this collapses to one point per segment, which is what Skia's own
    flattening would do with them.
    """
    approx_length = _distance(start, control) + _distance(control, end)
    steps = min(
        _MAX_SAMPLES_PER_SEGMENT,
        max(1, int(approx_length / _CURVE_SAMPLE_PX) + 1),
    )
    samples: list[tuple[float, float]] = []
    for step in range(1, steps + 1):
        t = step / steps
        u = 1.0 - t
        samples.append(
            (
                u * u * start[0] + 2 * u * t * control[0] + t * t * end[0],
                u * u * start[1] + 2 * u * t * control[1] + t * t * end[1],
            )
        )
    return samples


def _stamp_polyline(
    draw: ImageDraw.ImageDraw, polyline: list[tuple[float, float]], diameter: float
) -> None:
    """Round caps and round joins, matching `strokeCap`/`strokeJoin="round"`.

    Pillow's thick line is butt-capped per segment, so caps and joins are
    stamped as discs. A disc at *every* vertex is the literal definition of a
    round join, but a stroke may carry 4000 samples and this runs on a request
    thread, so interior joins are stamped only where leaving one out would show:
    the notch a missing join leaves is `r * (1 - cos(turn / 2))` deep, and below
    half a source pixel it cannot be seen in the region a model is asked to
    respect. Caps are always stamped — they are the whole stroke on a tap.
    """
    radius = diameter / 2.0
    if len(polyline) >= 2:
        draw.line(polyline, fill=_COVERED, width=max(1, round(diameter)))
    _disc(draw, polyline[0], radius)
    _disc(draw, polyline[-1], radius)
    for index in range(1, len(polyline) - 1):
        if (
            _join_gap(polyline[index - 1], polyline[index], polyline[index + 1], radius)
            > _JOIN_GAP_PX
        ):
            _disc(draw, polyline[index], radius)


def _join_gap(
    before: tuple[float, float],
    vertex: tuple[float, float],
    after: tuple[float, float],
    radius: float,
) -> float:
    incoming = _distance(before, vertex)
    outgoing = _distance(vertex, after)
    if incoming == 0.0 or outgoing == 0.0:
        return 0.0
    cosine = (
        (vertex[0] - before[0]) * (after[0] - vertex[0])
        + (vertex[1] - before[1]) * (after[1] - vertex[1])
    ) / (incoming * outgoing)
    # cos(turn / 2) via the half-angle identity, so no trig call per vertex.
    half = sqrt(max(0.0, (1.0 + max(-1.0, min(1.0, cosine))) / 2.0))
    return radius * (1.0 - half)


def _disc(draw: ImageDraw.ImageDraw, centre: tuple[float, float], radius: float) -> None:
    x, y = centre
    r = max(0.5, radius)
    draw.ellipse((x - r, y - r, x + r, y + r), fill=_COVERED)


def _distance(a: tuple[float, float], b: tuple[float, float]) -> float:
    return sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2)
