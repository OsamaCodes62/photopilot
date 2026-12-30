"""The provider abstraction: PhotoPilot's own vocabulary for an image edit.

plan/06-milestone-2-backend.md §3, ADR-002 and ADR-003 row 4. The abstraction
exists for two reasons and only one of them is testing. The other is that
PhotoPilot's masking vocabulary — normalised brush strokes — has no equivalent
on the Gemini Interactions API but does have one on Vertex AI Imagen. The
request model speaks PhotoPilot's language so that swapping providers is a
server-side change with no client and no API impact.
"""

from __future__ import annotations

from typing import Literal, Protocol, runtime_checkable

from pydantic import BaseModel, ConfigDict, Field

AspectRatio = Literal["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]
ImageSize = Literal["512px", "1K", "2K", "4K"]
LatencyClass = Literal["interactive", "batch"]

MimeType = Literal["image/jpeg", "image/png"]
ReferenceRole = Literal["style", "scene", "couple"]


class Stroke(BaseModel):
    """One brush stroke, in the client's exact persisted shape.

    Field names are the client's (`pts`, `r`) rather than this document's
    original `points`/`radius` because `MaskSpec` is a *persisted domain type*
    on the client — it lives in `project.json` and in `AIEditMetadata` — and a
    renaming layer between the two is one more place for a mask to land in the
    wrong position with no error. See mobile/src/domain/types.ts.

    `pts` are normalised 0..1 against the **displayed stage**, not against the
    source image.

    `r` is the brush **diameter** as a fraction of the stage WIDTH, and this is
    the one place the documents and the shipped code disagree. 04 §2 calls the
    constants "0.07 | 0.13 | 0.22 of stage WIDTH" and names them BRUSH_RADII,
    which reads as a radius; mobile/src/imaging/MaskCanvas.tsx paints them as
    `strokeWidth={stroke.r * width}`, which is a full band width. The shipped
    renderer wins, because the server's job is to reproduce **the region the
    user actually saw painted** — reading `r` as a radius would mark twice the
    area the overlay showed, which is a worse failure than a brush that is
    smaller than its name suggests. Flagged for sign-off; if the brush is meant
    to be larger, that is a one-constant change on the client and the server
    follows it automatically.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    pts: list[tuple[float, float]] = Field(min_length=1, max_length=4000)
    r: float = Field(gt=0, le=1)
    erase: bool = False


class DisplayToSourceTransform(BaseModel):
    """The display->source transform captured at paint time (§5.3).

    The stage is contain-fit inside a clamped-aspect box (ADR-003 §C3), so on
    any photo whose aspect falls outside that clamp there is real letterbox
    padding and normalised (0,0) is not the source image's (0,0). Mirrors
    mobile/src/imaging/maskGeometry.ts.

    `offset_x`/`offset_y` are the letterbox padding expressed in **source
    pixels**; `scale` converts display pixels to source pixels.
    """

    model_config = ConfigDict(frozen=True, extra="forbid", populate_by_name=True)

    offset_x: float = Field(alias="offsetX")
    offset_y: float = Field(alias="offsetY")
    scale: float = Field(gt=0)


class MaskImage(BaseModel):
    """A rasterised mask, as ADR-002's `MaskInput` describes it.

    ADR-002 §11 records that no document specifies the format, the colour
    convention or the pixel size, and 08 §3's mask-rasterisation row is the
    only concrete statement anywhere. That statement is adopted here as the
    convention, so a future provider does not have to guess:

    * 8-bit grayscale (`L`) PNG — half the bytes of RGBA, and no "is it alpha
      or luminance?" ambiguity.
    * **White (255) means edit this pixel**; black (0) means leave it alone.
    * Exactly the source image's pixel dimensions, which is what Imagen
      consumes directly.
    * Erase strokes composite `DstOut` — they remove coverage rather than
      painting black over it.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    data: bytes
    mime_type: Literal["image/png"] = "image/png"
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class MaskSpec(BaseModel):
    """Normalised strokes plus the transform, and optionally the rasterised
    mask those strokes produced.

    ADR-002 §4 and ADR-003 row 2 say `MaskInput` carries **both**: the rendered
    mask is what a native-mask provider consumes directly, and the strokes are
    kept so the mask can be re-rendered at any resolution, re-edited, or
    replayed after a resize. A flattened PNG at display size cannot be
    upsampled cleanly; strokes re-render exactly.

    `rendered` is optional because the Milestone 1 editor commits strokes and
    does not rasterise (mobile/src/state/generationStore.ts). That costs
    nothing: the strokes exist precisely so the mask can be re-rendered, and
    the Gemini path needs a marked *reference photo* rather than a mask image
    anyway. When a client does send `rendered`, a mask-aware provider uses it
    verbatim and no client change is needed — which is the whole point of the
    abstraction.
    """

    model_config = ConfigDict(frozen=True, extra="forbid", populate_by_name=True)

    strokes: list[Stroke] = Field(min_length=1, max_length=400)
    transform: DisplayToSourceTransform
    rendered: MaskImage | None = None


class SourceImage(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    data: bytes
    mime_type: MimeType
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class ImageEditRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    request_id: str
    """Idempotency key, and the mock's RNG seed."""

    user_intent: str
    """The user's sentence, verbatim, never pre-processed."""

    source: SourceImage
    references: tuple[SourceImage, ...] = ()
    """User-supplied reference photographs — "make it look like this" — sent
    as extra image slots AFTER the source and after any marked mask
    reference. Only ever non-empty for an adapter whose model has the slots
    for them: `ModelProfile.max_input_images` gates the route, because unlike
    a mask there is no text framing that can stand in for a photograph."""
    reference_role: ReferenceRole = "style"
    """How `references` are used. `"style"`: every one is guidance and the
    source is what gets edited. `"scene"`: the FIRST reference is the picture
    being changed and the source supplies the person placed into it (e.g. a
    Character swap template). Only changes the framing `build_prompt` writes —
    the images go on the wire in the same order either way."""
    mask: MaskSpec | None = None
    aspect_ratio: AspectRatio
    image_size: ImageSize
    latency_class: LatencyClass = "interactive"


class ImageEditResult(BaseModel):
    """Deliberately has no field for model id, interaction id, prompt version,
    thinking level, safety category or token counts.

    The rule that model names never reach the client is enforced by this type,
    not by discipline at the serialisation layer: `extra="forbid"` means a
    future adapter cannot quietly attach `model="..."` to the result and have
    it leak through a response serialiser.
    """

    model_config = ConfigDict(frozen=True, extra="forbid")

    image: bytes
    mime_type: MimeType
    width: int
    height: int
    provider_latency_ms: int
    synthid: Literal[True] = True
    """Every image from the Gemini 3.1 image models carries an invisible
    SynthID watermark; it is not disableable and survives resize, crop and
    recompression, so it is on the paid 'no watermark' export too (§4.4). The
    literal type forces anyone adding a provider that does *not* watermark to
    change the type and confront the paywall copy."""


@runtime_checkable
class ImageEditorProvider(Protocol):
    """ADR-003 row 4 fixes the name: `ImageEditorProvider` with `edit()`."""

    name: str

    async def edit(self, request: ImageEditRequest) -> ImageEditResult: ...

    async def health(self) -> bool: ...
