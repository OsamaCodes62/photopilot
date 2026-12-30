"""The framing text, and the version stamp that makes it auditable.

plan/06-milestone-2-backend.md §4.5. The prompt layer is **server-only**: the
client sends one sentence and never sees, stores or composes any of this. That
is what lets the framing change without an app release, and it is also why the
framing is the one thing a client cannot be blamed for.

`PROMPT_VERSION` is persisted on every `Version` row. Framing is the largest
uncontrolled variable in output quality, so when a support ticket says "edits
got worse last Tuesday" the answer has to be a join, not a memory. Bump it
whenever any string in this module changes — including whitespace, because the
model sees whitespace.
"""

from __future__ import annotations

from typing import Final

PROMPT_VERSION: Final = "2026-10-26.3"

#: §4.5 verbatim.
FRAMING: Final = (
    "You are editing a user's personal photograph. Preserve subject identity, framing and "
    "aspect ratio. Make only the requested change. Do not add text, logos, watermarks or "
    "borders. Return one image."
)

#: `FRAMING`'s counterpart for a request whose first reference is a SCENE
#: rather than a style guide (`ImageEditRequest.reference_role == "scene"`) —
#: templates like Character swap, where the user's photo supplies a person
#: and the reference is the picture being changed. `FRAMING`'s "preserve
#: framing" would point the model at the wrong image, so this replaces it
#: rather than following it.
SCENE_FRAMING: Final = (
    "You are placing the person from a user's personal photograph into a scene. Preserve "
    "that person's identity and likeness. Make only the requested change. Do not add text, "
    "logos, watermarks or borders. Return one image."
)

#: `FRAMING`'s counterpart for a COUPLE template (`reference_role == "couple"`):
#: image 1 is one person, image 3 is the other, and image 2 is a reference
#: picture of a couple whose scene, styling and mood the result recreates with
#: these two people in place of the ones shown. Neither person is "the" subject
#: and the reference is neither a style guide nor the picture being edited, so
#: neither `FRAMING` nor `SCENE_FRAMING` fits.
COUPLE_FRAMING: Final = (
    "You are creating a portrait of two real people from their personal photographs. Preserve "
    "each person's own identity, face and likeness exactly; never swap, blend or average their "
    "faces. Make only the requested change. Do not add text, logos, watermarks or borders "
    "unless the request asks for text. Return one image."
)

#: §5.2 verbatim. Magenta because the overlay has to be a colour that cannot be
#: mistaken for something in the photograph: the UI's ember #C25A2E is a
#: plausible skin tone, sunset or wood colour, and the model would have no way
#: to tell the marking from the subject. The overlay colour is a server-side
#: implementation detail with no relationship to what the user saw while
#: painting.
#:
#: "only inside the magenta region" is deliberately firm *to the model*. It is
#: not a promise — see `app.prompting.builder.build_prompt` for the UI-copy
#: consequence.
MASK_FRAMING: Final = (
    "Image 1 is the photo to edit. Image 2 is the same photo with a magenta overlay marking "
    "the region to change. Apply the following change only inside the magenta region and "
    "leave every pixel outside it identical. Do not output the magenta overlay."
)

#: ADR-004. Used in place of `MASK_FRAMING` whenever the adapter is not
#: sending a second, marked reference image — either because the provider's
#: own wire schema has room for only one input image (most Replicate-hosted
#: models researched for ADR-004 have a single `image`/`input_image` field,
#: not an array), or because the provider has a genuine native mask
#: parameter and a claim about a second image would be false (OpenAI's
#: Images edit endpoint). Deliberately says nothing about a second image —
#: `app.prompting.builder.build_prompt`'s `include_reference_image=False`
#: path is what stops that claim from being made when it would not be true.
TEXT_ONLY_MASK_FRAMING: Final = (
    "Focus the requested change on the region described below and leave the rest of the "
    "photo unchanged."
)
