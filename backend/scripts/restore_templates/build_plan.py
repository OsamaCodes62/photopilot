# ruff: noqa: E501
import json
import sys
from pathlib import Path

S = Path(sys.argv[1])


def text(t):
    return {"kind": "text", "text": t}


def photo():
    return {"kind": "image", "role": "photo"}


def note(lead, ph):
    return {
        "kind": "optional",
        "key": "note",
        "segments": [
            text(lead),
            {"kind": "blank", "key": "note", "placeholder": ph, "defaultValue": ""},
        ],
    }


def note_input(label):
    return [{"kind": "text", "key": "note", "label": label, "required": False, "maxLength": 80}]


KEEP = (
    "Keep every face, expression, pose and outfit and the whole composition exactly as they are, "
    "and do not add or remove people or objects or change anyone's age or identity"
)
DAMAGE = "scratches, cracks, creases, tears, stains, dust, fading and noise"
ITEMS = [
    dict(
        id="fx-restore-colorize",
        name="Restore & colorize",
        desc="Repairs the damage and adds natural colour to an old black and white photo.",
        segments=[
            text("Restore and colorize "),
            photo(),
            text(
                f": repair all damage ({DAMAGE}), recover lost detail and contrast, then add natural, historically plausible colour with realistic skin tones, believable clothing and surroundings and consistent lighting. {KEEP}"
            ),
            note(". Colour hints: ", "e.g. the dress was red"),
            text("."),
        ],
        inputs=note_input("COLOUR HINTS (OPTIONAL)"),
    ),
    dict(
        id="fx-restore-old-photo",
        name="Restore old photo",
        desc="Repairs scratches, cracks, stains and fading, and recovers lost detail.",
        segments=[
            text("Restore "),
            photo(),
            text(
                " as a carefully repaired version of the same photograph: remove scratches, dust, creases, tears, stains and fading, recover lost detail, contrast and tone, and reduce noise and grain. "
                + KEEP
                + ". Keep the photo's original look (black and white, sepia or colour)"
            ),
            note(", and also: ", "e.g. fix the torn corner"),
            text("."),
        ],
        inputs=note_input("ANYTHING SPECIFIC TO FIX? (OPTIONAL)"),
    ),
    dict(
        id="fx-colorize",
        name="Colorize black & white",
        desc="Adds natural, believable colour to a black and white or sepia photo.",
        segments=[
            text("Colorize "),
            photo(),
            text(
                " with natural, historically plausible colour: realistic skin tones, believable clothing and surroundings, consistent lighting and soft film-like saturation. Keep the fine detail and grain. "
                + KEEP
            ),
            note(". Colour hints: ", "e.g. the dress was red"),
            text("."),
        ],
        inputs=note_input("COLOUR HINTS (OPTIONAL)"),
    ),
    dict(
        id="fx-revive-colors",
        name="Revive faded colours",
        desc="Brings back rich colour and contrast in a faded or discoloured photo.",
        segments=[
            text("Revive the faded and discoloured colours in "),
            photo(),
            text(
                ": remove colour casts and fading, restore rich, natural colour, contrast and brightness, repair stains and spots and recover detail. "
                + KEEP
            ),
            note(". Also: ", "e.g. the sky should be blue"),
            text("."),
        ],
        inputs=note_input("ANYTHING SPECIFIC? (OPTIONAL)"),
    ),
    dict(
        id="fx-sharpen",
        name="Sharpen & enhance",
        desc="Removes blur, noise and compression, and brings back fine detail.",
        segments=[
            text("Enhance "),
            photo(),
            text(
                ": remove blur, noise and compression artefacts, recover fine detail and texture, and improve clarity and dynamic range. Keep it natural, with no plastic or over-smoothed skin and no new details invented. Keep the colours and keep every face, expression, pose and outfit and the whole composition exactly as they are, and do not add or remove people or objects or change anyone's age or identity."
            ),
        ],
        inputs=None,
    ),
    dict(
        id="fx-relight",
        name="Fix the lighting",
        desc="Lifts dark shadows, recovers highlights and balances exposure and colour.",
        segments=[
            text("Fix the lighting in "),
            photo(),
            text(
                ": lift dark shadows, recover blown highlights, balance exposure and white balance, and bring out natural colour and detail. Keep it realistic. "
                + KEEP
            ),
            note(". Mood: ", "e.g. warm golden hour"),
            text("."),
        ],
        inputs=note_input("MOOD (OPTIONAL)"),
    ),
]
items = []
for it in ITEMS:
    sentence = "".join(
        s["text"] if s["kind"] == "text" else "@Photo 1"
        for s in it["segments"]
        if s["kind"] != "optional"
    )
    items.append(
        {
            "file": str(S / "fixcards2" / f"{it['id']}.jpg"),
            "id": it["id"],
            "name": it["name"],
            "cat": "fix-restore",
            "mode": "design",
            "segments": it["segments"],
            "inputs": it["inputs"],
            "desc": it["desc"],
            "prompt": sentence[:400],
        }
    )
(S / "fix_plan2.json").write_text(
    json.dumps(
        {
            "categories": [{"id": "fix-restore", "name": "Fix & restore", "layout": "scroller"}],
            "items": items,
        },
        indent=1,
        ensure_ascii=False,
    )
)
print(len(items), "templates; order:", [i["id"] for i in items])
