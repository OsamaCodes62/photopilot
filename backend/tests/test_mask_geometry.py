"""The mask coordinate transform and the marked-reference render.

plan/06-milestone-2-backend.md §5.3 and §11 Step 11: "the coordinate-transform
is a real bug, not a detail" — strokes are normalised against the *displayed*
stage, which is letterboxed on any photo whose aspect falls outside the
client's clamp, so normalised (0,0) is not the source image's (0,0) on most
real photos. The required unit test is explicit: a stroke at the visual centre
of a deliberately non-2:3 photo must map to the source image's centre.
"""

from __future__ import annotations

import io

import pytest
from PIL import Image

from app.imaging.mask import (
    denormalise_point,
    mask_bbox_normalised,
    render_alpha_mask_png,
    render_coverage,
    render_marked_reference,
    stroke_width_px,
)
from app.providers.base import DisplayToSourceTransform, MaskImage, MaskSpec, SourceImage, Stroke
from tests.conftest import make_jpeg

# A 4:3 source — deliberately not the 2:3 the four reference assets are.
_SOURCE_W, _SOURCE_H = 1200, 900


def _transform(
    offset_x: float = 0.0, offset_y: float = 0.0, scale: float = 1.0
) -> DisplayToSourceTransform:
    return DisplayToSourceTransform(offset_x=offset_x, offset_y=offset_y, scale=scale)


def test_denormalise_point_matches_the_documented_invariant() -> None:
    """The exact example from `denormalise_point`'s own docstring."""
    t = _transform(offset_x=137.5, offset_y=0.0, scale=2.0)
    x, y = denormalise_point(0.5, 0.5, t, 800, 1200)
    assert x == pytest.approx(400.0)
    assert y == pytest.approx(600.0)


@pytest.mark.parametrize(
    "offset_x,offset_y",
    [(0.0, 0.0), (137.5, 0.0), (0.0, 88.0), (50.0, 25.0)],
)
def test_visual_centre_always_maps_to_source_centre_on_a_4x3_photo(
    offset_x: float, offset_y: float
) -> None:
    """§5.3's required test, generalised: because letterbox padding is
    symmetric, the display's centre maps to the source's centre regardless of
    how much padding there is — a flipped sign in the offset term would break
    this for every non-zero offset above."""
    t = _transform(offset_x=offset_x, offset_y=offset_y)
    x, y = denormalise_point(0.5, 0.5, t, _SOURCE_W, _SOURCE_H)
    assert x == pytest.approx(_SOURCE_W / 2)
    assert y == pytest.approx(_SOURCE_H / 2)


def test_denormalise_point_top_left_corner_accounts_for_letterbox() -> None:
    """A plus sign here (the bug §5.3 warns against) would shift every
    non-centre point by twice the letterbox on a non-2:3 photo."""
    t = _transform(offset_x=100.0, offset_y=0.0)
    x, _y = denormalise_point(0.0, 0.5, t, _SOURCE_W, _SOURCE_H)
    assert x == pytest.approx(-100.0)


def test_stroke_width_px_scales_with_stage_width_in_source_pixels() -> None:
    stroke = Stroke(pts=[(0.5, 0.5)], r=0.1)
    t = _transform(offset_x=100.0)
    width = stroke_width_px(stroke, t, _SOURCE_W)
    assert width == pytest.approx(0.1 * (_SOURCE_W + 200.0))


def test_render_coverage_dimensions_match_source() -> None:
    mask = MaskSpec(strokes=[Stroke(pts=[(0.5, 0.5)], r=0.2)], transform=_transform())
    coverage = render_coverage(mask, _SOURCE_W, _SOURCE_H)
    assert coverage.size == (_SOURCE_W, _SOURCE_H)
    assert coverage.mode == "L"
    # A stroke at the centre must actually paint something.
    assert coverage.getbbox() is not None


def test_render_coverage_single_erase_stroke_leaves_nothing_covered() -> None:
    """`MaskSpec` requires at least one stroke, so an "erase everything" mask
    is expressed as one erase stroke over empty coverage — subtracting from
    nothing must stay nothing, never wrap around to "everything covered"."""
    mask = MaskSpec(
        strokes=[Stroke(pts=[(0.5, 0.5)], r=0.5, erase=True)],
        transform=_transform(),
    )
    coverage = render_coverage(mask, _SOURCE_W, _SOURCE_H)
    assert coverage.getbbox() is None


def test_render_coverage_erase_after_paint_removes_the_painted_region() -> None:
    paint_then_erase = MaskSpec(
        strokes=[
            Stroke(pts=[(0.5, 0.5)], r=0.4),
            Stroke(pts=[(0.5, 0.5)], r=0.4, erase=True),
        ],
        transform=_transform(),
    )
    coverage = render_coverage(paint_then_erase, _SOURCE_W, _SOURCE_H)
    assert coverage.getbbox() is None


def test_mask_bbox_normalised_is_within_the_unit_square() -> None:
    mask = MaskSpec(
        strokes=[Stroke(pts=[(0.25, 0.25), (0.35, 0.35)], r=0.1)], transform=_transform()
    )
    box = mask_bbox_normalised(mask, _SOURCE_W, _SOURCE_H)
    assert box is not None
    left, top, right, bottom = box
    assert 0.0 <= left < right <= 1.0
    assert 0.0 <= top < bottom <= 1.0


def test_mask_bbox_normalised_is_none_for_an_all_erase_mask() -> None:
    mask = MaskSpec(strokes=[Stroke(pts=[(0.5, 0.5)], r=0.3, erase=True)], transform=_transform())
    assert mask_bbox_normalised(mask, _SOURCE_W, _SOURCE_H) is None


def test_render_alpha_mask_png_is_transparent_where_the_brush_covers() -> None:
    """ADR-004: OpenAI's native mask parameter reads transparent pixels as
    "edit here" — the opposite polarity of `render_mask_png`'s white=covered
    convention, so this asserts the actual alpha value rather than assuming
    the inversion happened."""
    mask = MaskSpec(strokes=[Stroke(pts=[(0.5, 0.5)], r=0.3)], transform=_transform())

    alpha_png = render_alpha_mask_png(mask, _SOURCE_W, _SOURCE_H)

    with Image.open(io.BytesIO(alpha_png)) as decoded:
        assert decoded.mode == "RGBA"
        assert decoded.size == (_SOURCE_W, _SOURCE_H)
        centre_alpha = decoded.getpixel((_SOURCE_W // 2, _SOURCE_H // 2))[3]
        corner_alpha = decoded.getpixel((2, 2))[3]
    assert centre_alpha < 10  # painted -> transparent -> edit here
    assert corner_alpha > 245  # untouched -> opaque -> leave alone


def test_render_alpha_mask_png_uses_the_clients_own_rendered_mask_when_present() -> None:
    rendered = Image.new("L", (_SOURCE_W, _SOURCE_H), 0)
    rendered.paste(255, (0, 0, _SOURCE_W // 2, _SOURCE_H))
    buffer = io.BytesIO()
    rendered.save(buffer, format="PNG")
    mask = MaskSpec(
        strokes=[Stroke(pts=[(0.9, 0.9)], r=0.05)],  # would cover only the corner if rasterised
        transform=_transform(),
        rendered=MaskImage(data=buffer.getvalue(), width=_SOURCE_W, height=_SOURCE_H),
    )

    alpha_png = render_alpha_mask_png(mask, _SOURCE_W, _SOURCE_H)

    with Image.open(io.BytesIO(alpha_png)) as decoded:
        left_alpha = decoded.getpixel((10, _SOURCE_H // 2))[3]
        right_alpha = decoded.getpixel((_SOURCE_W - 10, _SOURCE_H // 2))[3]
    assert left_alpha < 10  # the client's own rendered mask covers the left half
    assert right_alpha > 245


def test_render_marked_reference_matches_source_dimensions_and_paints_magenta() -> None:
    source = SourceImage(
        data=make_jpeg(_SOURCE_W, _SOURCE_H, color=(10, 10, 10)),
        mime_type="image/jpeg",
        width=_SOURCE_W,
        height=_SOURCE_H,
    )
    mask = MaskSpec(strokes=[Stroke(pts=[(0.5, 0.5)], r=0.3)], transform=_transform())

    marked_png = render_marked_reference(source, mask)

    with Image.open(io.BytesIO(marked_png)) as marked:
        assert marked.size == (_SOURCE_W, _SOURCE_H)
        centre = marked.convert("RGB").getpixel((_SOURCE_W // 2, _SOURCE_H // 2))
    # Magenta (255, 0, 255) blended at alpha 200/255 over a near-black pixel
    # must push red and blue up and green must stay low.
    assert centre[0] > 150
    assert centre[2] > 150
    assert centre[1] < 50


def test_render_marked_reference_uses_the_clients_own_rendered_mask_when_dimensions_match() -> None:
    """ADR-002: when the client already rasterised its mask, that rendering is
    used verbatim rather than re-derived from strokes, because the region the
    server marks must be provably the region the user was shown."""
    rendered = Image.new("L", (_SOURCE_W, _SOURCE_H), 255)
    buf = io.BytesIO()
    rendered.save(buf, format="PNG")

    source = SourceImage(
        data=make_jpeg(_SOURCE_W, _SOURCE_H, color=(0, 0, 0)),
        mime_type="image/jpeg",
        width=_SOURCE_W,
        height=_SOURCE_H,
    )
    # A single narrow stroke that would cover almost nothing on its own -
    # if the rendered mask (fully white = fully covered) is honoured instead,
    # every corner of the image should be marked.
    mask = MaskSpec(
        strokes=[Stroke(pts=[(0.01, 0.01)], r=0.01)],
        transform=_transform(),
        rendered=MaskImage(data=buf.getvalue(), width=_SOURCE_W, height=_SOURCE_H),
    )

    marked_png = render_marked_reference(source, mask)
    with Image.open(io.BytesIO(marked_png)) as marked:
        corner = marked.convert("RGB").getpixel((2, 2))
    assert corner[0] > 150 and corner[2] > 150 and corner[1] < 50


def test_render_marked_reference_falls_back_to_strokes_on_rendered_dimension_mismatch() -> None:
    """A `mask.rendered` whose declared size does not match the source is
    worse than no rasterisation at all — it would be stretched over the
    photo — so it must be ignored in favour of re-deriving from strokes."""
    mismatched = Image.new("L", (10, 10), 255)
    buf = io.BytesIO()
    mismatched.save(buf, format="PNG")

    source = SourceImage(
        data=make_jpeg(_SOURCE_W, _SOURCE_H, color=(0, 0, 0)),
        mime_type="image/jpeg",
        width=_SOURCE_W,
        height=_SOURCE_H,
    )
    mask = MaskSpec(
        strokes=[Stroke(pts=[(0.5, 0.5)], r=0.2)],
        transform=_transform(),
        rendered=MaskImage(data=buf.getvalue(), width=10, height=10),
    )

    # Must not raise, and must still produce a correctly-sized image derived
    # from the strokes rather than the mismatched rendered mask.
    marked_png = render_marked_reference(source, mask)
    with Image.open(io.BytesIO(marked_png)) as marked:
        assert marked.size == (_SOURCE_W, _SOURCE_H)
