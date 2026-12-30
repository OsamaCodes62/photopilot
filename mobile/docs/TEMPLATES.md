# Adding a template

A template is a reference image plus a guided sentence. Everything a template
differs by is **data** — no screen is written per template — so adding one is
four small edits and no new components.

Source of truth for the flow itself:
`Design/design_handoff_template_upload_flow`. This file is only the recipe.

---

## The four places a template lives

| # | File | What goes there |
|---|---|---|
| 1 | `mobile/assets/templates/<id>.jpg` | The reference image itself |
| 2 | `src/assets/templates/index.ts` | `require()` of that file, keyed by style id |
| 3 | `src/domain/templates.ts` | The `TemplateSpec` — sentence, ideas, copy |
| 4 | `src/domain/styleCatalog.ts` | The catalogue entry, in the category that fits it (`PLACEMENT`, with `tags` for others) |

The id must be **identical** in 2 and 4. `state/styleCatalogStore.ts` joins
them by that key and turns the bundled asset into a real local file — it has
to be a real file, because the reference is uploaded at generate time like any
other attachment (`ai/httpProvider.ts`).

---

## 1. The image

Sources arrive as `.webp`. Convert to `.jpg` at **1200 px tall**, width
whatever the aspect gives:

```bash
ffmpeg -i "<source>.webp" -vf "scale=-2:1200" -q:v 4 assets/templates/<id>.jpg
```

That matches the existing set (805–898 × 1200, 115–300 KB). It ships in the
binary, so keep it in that range rather than dropping in a 4 MB master.

## 2. Register the asset

```ts
// src/assets/templates/index.ts
'<id>': require('../../../assets/templates/<id>.jpg'),
```

## 3. Write the spec

```ts
// src/domain/templates.ts
export const <NAME>_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',        // see below — this is the decision that matters
  generatingStep: 'Doing the thing',
  copy: { refTitle, refSub, photoTitle, photoSub, bothSub, refNeed },
  examples: { caption: ['…', '…'] }, // only if the template sentence has blanks
  ideas: [ /* first one isTemplate: true */ ],
};
```

### `referenceRole` — the one real decision

* **`'scene'`** — the reference **is** the picture. The layout, the graphics,
  the captions all survive; Photo 1 only supplies the person who goes into it.
  Every template added so far is this.
* **`'style'`** (the default) — the reference is only guidance, and Photo 1 is
  the thing being edited. Fluted glass is the one example.

It is sent to the server as `reference_role` and decides the framing the model
is given (`backend/app/prompting/builder.py`). Getting it wrong is the
difference between "put me in that collage" and "make my photo look vaguely
like that collage".

### Slot numbering

Fixed by slot, never by position in the sentence:

```
slot 1 = the user's photo      (the `photo` segment)
slot 2 = the template reference (the `ref` segment)
slot 3+ = extras added with the editor's + tile, after "Edit as text"
```

Numbers never shift. Remove slot 2 and slot 3 is still slot 3.

### The + tile: no extras while guided

In guided mode the template sentence decides how many images the edit uses,
so the user cannot attach their own. The + tile is hidden, and appears only
while one of the **sentence's own** images has been removed from the tray;
tapping it asks for that image (the same as tapping its tag). So the user
can put back exactly as many images as the sentence has, never more.

**Edit as text** lifts this: in full-text mode + adds extras up to
`MAX_ATTACHMENTS` (three, Photo 1 included) and shows disabled at the cap.
The rule is `addTile` / `canAddExtra` in `src/domain/templateEditor.ts`; a
new template needs nothing for it.

### Ideas

The first idea is the template itself (`isTemplate: true`, the sparkle chip).
The rest are the "Try these ideas" chips. Three or four total reads well.

Chips that have earned their place across the set: `Change background`,
`Change outfit`, `Replace visual elements`, and something template-specific.

### Making an edit *optional*

Give the blank a `defaultValue` of what the reference already says:

```ts
blank('caption', 'your caption', '#in my feelings')
```

The sentence then asks for the caption that is already there, so leaving it
alone is a no-op and changing it is one tap. This is how "optionally change
the text" is expressed — there is no optional-segment type, and there does
not need to be.

On the upload screen the same default is the field's **placeholder**, not
its value: the field starts empty, and a field left empty sends the default
(`effectiveBlanks`). In the editor's guided sentence it shows as the blank's
value, as before.

A blank with `defaultValue: ''` is the opposite: **required**, because
`allBlanksFilled` gates Send (and Generate) on every blank being non-empty.
Its upload-screen field is drawn dashed until filled. No template has one
in its template sentence today.

### Put the blank in the TEMPLATE sentence, not only in a follow-up chip

If the thing a user will want to change is *the joke itself* — the caption in
`Marked up`, the battery reading in `1% energy` — the blank belongs in the
`isTemplate: true` sentence. A chip three taps away is not where someone
looks for it.

The pattern is the same either way: default it to what the reference
already shows (`'1%'`, `'#in my feelings'`), so the default output matches
the card the user tapped, and changing it is one tap rather than a
requirement. Repeat the same blank `key` in the follow-up chip and the typed
value carries across when they switch chips.

### Character only, or character and text

Every template is one of two kinds, and the template sentence says which:

* **Character only** — the picture stays exactly as it is and only the person
  changes. The template sentence has **no blank**; there is nothing else in
  the reference a user would want to rewrite. Follow-up chips are
  `Change background` / `Change outfit` (the `swapChips` helper) plus one
  specific to the template.
  `Crayon canyon`, `Sketchbook adoration`, `Chrome stars`, `Big head`,
  `Skyline perch`, `Grad & Tung Tung`, `Soft film`.
* **Character and text** — the person changes, and so can a piece of the
  picture's own text. The text is a blank **in the template sentence**,
  defaulted to what the reference already shows, with `examples` for the
  upload screen's typewriter, and a `Change text` chip rewrites it alone
  using the same blank `key`.
  `Photo stack`, `Enamel pin`, `Banner drop`, `Trainer card`,
  `Profile breakout` (and the older `Marked up`, `1% energy`,
  `Sketch journal`).

`src/domain/__tests__/styleCatalog.test.ts` holds both lists and checks each
template against its kind — add a new id to the right one.

Do not use song lyrics as a default or an example, even when the reference
shows them. `Banner drop`'s references do, so its default is our own
wording (`'Main character energy'`).

### Text on the upload screen — fields and `examples`

Every blank in the **template sentence** (the `isTemplate: true` idea)
becomes a text field on Template upload, so a template that needs words is
finished there without a trip to the editor. Blanks that only appear in
follow-up chips stay in the editor. This is automatic — adding a blank to
the template sentence is all it takes — so only put a blank there if it is
worth a field on the first screen (Fluted glass's accessory and lighting
are, just about).

What the user gets, from `src/screens/TemplateUploadScreen.tsx` and
`src/features/template-editor/TemplateTextFields.tsx`:

* **Layout.** The images fill the top — the reference over the user's photo,
  full width, sharing the space; or the reference alone for a
  `referenceIsPhoto` template. The fields, Generate and Edit in editor sit in
  a panel docked to the bottom (the editor's bottom-panel treatment). A
  template with no blanks keeps the original stacked layout.
* **Keyboard.** The panel rides up with the keyboard (`KeyboardStickyView`),
  the images behind it dim under a scrim that follows the keyboard's
  progress, and tapping the scrim puts the keyboard away. Edit in editor
  hides while typing. A text-only template focuses its first field once the
  push has landed, so the keyboard is already up.
* **Field.** Labelled from the blank's placeholder (`'your banner text'` →
  `BANNER TEXT`). Empty, with the default as the placeholder. Caps lock and
  autocapitalisation follow the default's case (`FIFA` types in capitals,
  `lianne` in lowercase). Return moves to the next field; Done on the last
  one generates.
* **Typewriter.** While a field is empty and not focused, its placeholder
  types out the default, then each of `examples[key]` in turn — typed,
  held, deleted, next (`useTypewriter`). Focusing the field stops it and
  swaps the samples for a plain, still `Type your text` (`WRITE_PROMPT`, the
  same on every field — the label says what it is for), so nothing moves
  beside the caret while the user writes; blurred
  and still empty, the typewriter starts again. A text-only template, which
  focuses its field on arrival, therefore opens on the prompt. Static under Reduce Motion. A
  second field starts a beat later so two don't type in lockstep.
* **Carried across.** Typed values live in the template session
  (`templateSessionStore` `blanks`), so the editor opens with them and
  coming back shows what was typed there. Clearing a field removes the key,
  so the default applies again in both places.

Writing `examples`, keyed by blank key:

```ts
examples: {
  banner: ['Out of office, permanently', 'Happy birthday, Maya', 'Sorry I missed your call'],
},
```

* Two or three, in the **same case and about the same length** as the
  default — they are shown in the reference's own lettering, and a
  three-word banner should not suggest a paragraph.
* Inspiration only. A field left empty sends the **default**, never
  whichever example happened to be on screen — so make the default the
  most generally useful of them.
* Generic first names (`Maya`, `Sam`) rather than anyone real; no lyrics,
  no brands the reference did not already carry.

`styleCatalog.test.ts` checks every character-and-text template has at
least two examples for each template-sentence blank.

### Two pages that are two templates — `variants`

`TEMPLATE_EXAMPLE_ASSETS` adds pages that are **only illustration**: the
style detail screen pages through them, and the first page is still the one
attached to the edit (`Editorial de Papel`, `Skyline perch`).

When the second picture is a template of its own — `Banner drop`'s second
shot keeps its people and changes only the banner — give the catalogue entry
`variants: [...]` instead. Each variant is a full `style(...)` with its own
id, its own spec and its own entry in `TEMPLATE_REFERENCE_ASSETS`. It is
not listed on Home, but `findStyle` finds it by id, so every screen after
the detail screen treats it like any other style. The page on screen when
the user taps **Use this style** is the one used, and the name, description
and cost under the hero follow the page. Typed text is per style, so a
variant does not share its parent's.

### A template that needs no photo — `referenceIsPhoto`

A text-only edit has no character to swap in, so it needs nothing from the
user. Set `referenceIsPhoto: true` and write the sentences with `photo`,
never `ref`: the reference *is* Photo 1. The upload screen then asks for no
photo (the detail screen says `NO PHOTO NEEDED`), and the editor does not
attach the reference a second time as slot 2. Leave `referenceRole` unset —
nothing is being placed into a scene. `ROOFTOP_BANNER_TEXT_TEMPLATE` is the
example; give it a blank, or there is nothing for the user to do.

### Be explicit about structure the model can invert

If the reference has a structure a reader infers but a model might not — a
two-pane before/after, a hero-plus-grid — say which part holds what, in the
sentence. `HAMSTER_Y2K_TEMPLATE` spells out lower pane vs upper pane for
exactly this reason.

## 4. Add the catalogue entry

```ts
// src/domain/styleCatalog.ts — inside `BUNDLED_TEMPLATES`, and add it to `PLACEMENT`
{
  ...style(
    '<id>',
    'Card name',
    'One line, <= 90 chars, what the user gets.',
    'The fallback prompt, used only if the template data is ever dropped'
  ),
  template: <NAME>_TEMPLATE,
},
```

Import the spec at the top of the file. `heroUri` is filled in by the store;
do not set it here.

---

## Naming

Source files are named for the *concept* ("social media - Subject Style Swap").
Card names are named for the *look*, because that is what the user is choosing
between: `Fluted glass`, `Character swap`, `Post cull`, `Marked up`,
`My space`, `Hamster Y2K`, `Rainbow portrait`, `1% energy`, `Banner drop`,
`Enamel pin`. Renaming a card is
a one-line change; renaming an **id** is not — it is the asset key too.

Source filenames also carry stray spaces and inconsistent casing
(`social media -Only 1% Energy Left .webp` has both a leading and a trailing
space). Quote them in the `ffmpeg` call and do not derive the id from them.

---

## Verify

```bash
npm run verify
```

Typecheck, lint, tests and both platform exports. The template tests
(`src/domain/__tests__/templates.test.ts`) reference specs by name, so adding
one never breaks them. Do add the new id to `CHARACTER_ONLY` or
`CHARACTER_AND_TEXT` in `src/domain/__tests__/styleCatalog.test.ts`.

Then look at it: Home → its category row → the card → **Use this style**.
Confirm the reference renders on the upload screen, not just on the card — a
wrong id in step 2 shows a card and an empty upload screen, and nothing fails
loudly. For a text template, also check the field appears with its
typewriter placeholder, the keyboard lifts the panel, and **Edit in editor**
opens with the same text.

---

## Worked example

`Post cull`, end to end:

```bash
ffmpeg -i "Social media Post Cull.webp" -vf "scale=-2:1200" -q:v 4 \
  assets/templates/post-cull.jpg
```

```ts
// src/assets/templates/index.ts
'post-cull': require('../../../assets/templates/post-cull.jpg'),

// src/domain/templates.ts
export const POST_CULL_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Culling your camera roll',
  copy: { /* … */ },
  ideas: [
    {
      label: 'Post cull',
      isTemplate: true,
      segments: [
        t('Replace the character in '), ref, t(' with '), photo,
        t(', keeping the posted-and-deleted layout, the large hero frame and the grid of near-identical outtakes.'),
      ],
    },
    // + Change the captions / Change background / Change outfit
  ],
};

// src/domain/styleCatalog.ts
{
  ...style('post-cull', 'Post cull',
    'The one you posted, beside the grid of near-identical ones you deleted.',
    'Place the subject into a posted-and-deleted camera-roll collage'),
  template: POST_CULL_TEMPLATE,
},
```

## Worked example — character and text

`Enamel pin`: the person changes and so does the caption. `sceneCopy` and
`swapChips` are the helpers the newer specs share for the picker copy and
the Change background / Change outfit chips.

```ts
// src/domain/templates.ts
export const RETRO_BADGE_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Stamping your enamel pin',
  copy: sceneCopy('poster'),
  // The upload field's typewriter: after the default, these.
  examples: { caption: ['SUNDAY CLUB — 2026', 'MAYA — EST. 1999', 'CITY GIRL — 2026'] },
  ideas: [
    {
      label: 'Enamel pin',
      isTemplate: true,
      segments: [
        t('Replace the person in '), ref, t(' with '), photo,
        t(' in both panes: …, captioned '),
        // In the TEMPLATE sentence, so it is a field on the upload screen.
        blank('caption', 'your caption', 'TAMA DENSHA — 2026'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '), ref, t(', change the caption under the pin to '),
        blank('caption', 'your caption', 'TAMA DENSHA — 2026'), // same key
        t(', keeping the font, size and position.'),
      ],
    },
    ...swapChips('the pose, so the pin still matches the photo'),
  ],
};
```

Then add `'retro-badge'` to `CHARACTER_AND_TEXT` in `styleCatalog.test.ts`.
