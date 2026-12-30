// mobile/src/domain/templates.ts
//
// Templates are data (Design/design_handoff_template_upload_flow §"Templates
// are data"): one upload screen and one guided editor serve every template,
// and what differs per template — its idea chips, their sentences, the copy
// on the image picker, the middle line of the generating screen — lives
// here. Pure, like the rest of domain/ (ADR-003 C1): no I/O, no React.
//
// A template's prompt is a list of SEGMENTS, not a string, because only
// part of it is the user's to edit. Text is fixed, an image tag stands for a
// numbered attachment slot, and a blank is a short editable phrase.
//
// SLOT NUMBERING is the one rule everything below leans on, and it is fixed
// by slot, never by position in the text:
//   slot 1 = the user's photo (the image being edited, always),
//   slot 2 = the template reference,
//   slot 3, 4 … = extra images added with the editor's + tile, in attach order.
// Numbers never shift — remove slot 2 and slot 3 is still slot 3. Every
// mention in the prompt ("@Photo 2") resolves by that number to whatever
// attachment currently sits in the slot, never by a label or by where the
// mention happens to be in the sentence (§"Normalizing the prompt").

import type { TemplateInput } from './templateInputs';
import {
  inputFor,
  inputIssue,
  leafSegments,
  resolveValue,
  validateTemplateSpec,
} from './templateInputs';
export type { TemplateInput } from './templateInputs';

export type ImageRole = 'photo' | 'ref' | 'partner';

export type TemplateSegment =
  | { kind: 'text'; text: string }
  | { kind: 'image'; role: ImageRole }
  | {
      kind: 'blank';
      /** Values are kept per key, so switching idea chips keeps what was
       *  typed into a blank the two sentences share. */
      key: string;
      placeholder: string;
      /** Prefilled value. Empty string for a blank the user must fill. */
      defaultValue: string;
    }
  /** The items of a declared `list` input, joined as that input says
   *  (domain/templateInputs.ts). */
  | { kind: 'list'; key: string; placeholder: string }
  /** A fragment of the sentence that is only there when the input named by
   *  `key` has a value — ", a name tag reading {name}". Holds text, blanks
   *  and lists only: no images, no nesting. */
  | { kind: 'optional'; key: string; segments: Exclude<TemplateSegment, { kind: 'image' | 'optional' }>[] };

export interface TemplateIdea {
  label: string;
  /** The first idea is the template itself — the chip with the sparkle. */
  isTemplate: boolean;
  segments: TemplateSegment[];
}

export interface TemplateCopy {
  /** Picker title/subtitle when the reference (slot 2) is being filled. */
  refTitle: string;
  refSub: string;
  /** … and when the user's photo (slot 1) is. */
  photoTitle: string;
  photoSub: string;
  /** Step 1 of the two-step picker, when both images were removed. */
  bothSub: string;
  /** "The template needs your photo and ___." */
  refNeed: string;
}

/** How a template's reference (slot 2) is used — sent to the server as
 *  `reference_role`, which decides the framing the model is given (backend
 *  app/prompting/builder.py). `style`: the reference is guidance and Photo 1
 *  is what gets edited. `scene`: the reference IS the picture being edited,
 *  and Photo 1 supplies the person put into it (Character swap). `couple`:
 *  Photo 1 and the partner's photo (slot 3) are the two people, and the
 *  reference is a picture of a couple to recreate with them. */
export type ReferenceRole = 'style' | 'scene' | 'couple';

export interface TemplateSpec {
  ideas: TemplateIdea[];
  /** Defaults to 'style'. */
  referenceRole?: ReferenceRole;
  /** The template edits its OWN reference and needs nothing from the user —
   *  a text-only change, where there is no character to swap in. The
   *  reference is then Photo 1 itself: the upload screen asks for no photo,
   *  and the editor does not attach the reference a second time as slot 2.
   *  Its sentences mention `photo`, never `ref`. */
  referenceIsPhoto?: boolean;
  /** Middle line of the generating screen, e.g. "Applying Fluted glass". */
  generatingStep: string;
  copy: TemplateCopy;
  /** More ways to fill the template sentence's blanks, by blank key — typed
   *  out one after another as the placeholder of Template upload's empty
   *  text fields, after the blank's own default. Inspiration only: a field
   *  left empty still sends the default. */
  examples?: Record<string, string[]>;
  /** What each field asks for beyond its blank: required or optional, its own
   *  limits, a list, a choice. Keyed by the blank's / list's `key`; a blank
   *  with no entry behaves as it always has. See domain/templateInputs.ts. */
  inputs?: TemplateInput[];
}

export const PHOTO_SLOT = 1;
export const REFERENCE_SLOT = 2;
export const FIRST_EXTRA_SLOT = 3;
/** A couple template's second person. It shares slot 3 with the editor's first
 *  extra image: a couple template has no extras, and its editor link is hidden. */
export const PARTNER_SLOT = 3;
/** Three images per edit, Photo 1 included — a product decision tighter
 *  than both the handoff's "suggested cap: 4" and the server's own limit
 *  (one source plus `reference_asset_ids` max_length 3, backend/
 *  app/schemas.py). Fewer images also keeps more models eligible
 *  (`ModelProfile.max_input_images`). A template therefore has room for
 *  its reference plus one extra. */
export const MAX_ATTACHMENTS = 3;
/** Every attachment but slot 1. */
export const MAX_REFERENCE_IMAGES = MAX_ATTACHMENTS - 1;

export function slotForRole(role: ImageRole): number {
  return role === 'photo' ? PHOTO_SLOT : role === 'partner' ? PARTNER_SLOT : REFERENCE_SLOT;
}

/** What an image tag in a sentence is called on screen. */
export function roleLabel(role: ImageRole): string {
  return role === 'photo' ? 'Photo 1' : role === 'partner' ? "Partner's photo" : 'Reference';
}

export function mentionFor(slot: number): string {
  return `@Photo ${slot}`;
}

// ---------------------------------------------------------------- builders

const t = (text: string): TemplateSegment => ({ kind: 'text', text });
const photo: TemplateSegment = { kind: 'image', role: 'photo' };
const ref: TemplateSegment = { kind: 'image', role: 'ref' };
const blank = (key: string, placeholder: string, defaultValue = ''): TemplateSegment => ({
  kind: 'blank',
  key,
  placeholder,
  defaultValue,
});

// ------------------------------------------------------------- seed specs

export const FLUTED_GLASS_TEMPLATE: TemplateSpec = {
  generatingStep: 'Applying Fluted glass',
  copy: {
    refTitle: 'Choose a style reference',
    refSub: 'Replaces the reference you removed. Your photo will be restyled to look like this image.',
    photoTitle: 'Choose the photo to edit',
    photoSub: 'Replaces Photo 1 you removed. This is the photo the template changes.',
    bothSub: 'You removed both images. Start with the photo the template changes, then pick a style reference.',
    refNeed: 'a style reference',
  },
  examples: {
    prop: ['a silver chain', 'round sunglasses', 'a knit beanie'],
    light: ['warm, golden', 'cool, blue-hour', 'hard, direct'],
  },
  ideas: [
    {
      label: 'Fluted glass',
      isTemplate: true,
      segments: [
        t('Place '),
        photo,
        t(' behind fluted glass in the style of '),
        ref,
        t(', wearing '),
        blank('prop', 'an accessory', 'white headphones'),
        t(', with '),
        blank('light', 'lighting', 'soft, diffused'),
        t(' light and a grey ribbed backdrop.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Change the background of '),
        photo,
        t(' to '),
        blank('bg2', 'your preferred background'),
        t(', while keeping the subject and composition.'),
      ],
    },
    {
      label: 'Change lighting',
      isTemplate: false,
      segments: [
        t('Relight '),
        photo,
        t(' with '),
        blank('light2', 'your preferred lighting'),
        t(', keeping the face and expression unchanged.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Dress the person in '),
        photo,
        t(' in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the pose and background.'),
      ],
    },
  ],
};

export const CHARACTER_SWAP_TEMPLATE: TemplateSpec = {
  // "Replace the character in [Reference] with [Photo 1]" edits the scene,
  // not the user's photo.
  referenceRole: 'scene',
  generatingStep: 'Swapping in your character',
  copy: {
    refTitle: 'Choose the scene',
    refSub: 'Replaces the scene you removed. You will be placed into this image in place of its character.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who goes into the scene.',
    bothSub: 'You removed both images. Start with your photo, then pick the scene to put yourself in.',
    refNeed: 'a scene',
  },
  ideas: [
    {
      label: 'Character swap',
      isTemplate: true,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', while keeping the original style, composition, and background.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', and change the background to '),
        blank('bg2', 'your preferred background'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the pose and background.'),
      ],
    },
  ],
};

export const POST_CULL_TEMPLATE: TemplateSpec = {
  // Scene, not style, for the same reason Character swap is: the reference
  // IS the picture — the posted/deleted collage, its hero frame, its grid of
  // near-identical outtakes and their checkmarks — and Photo 1 only supplies
  // the person who appears throughout it.
  referenceRole: 'scene',
  generatingStep: 'Culling your camera roll',
  copy: {
    refTitle: 'Choose the layout',
    refSub: 'Replaces the layout you removed. You will be put into this collage in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who appears in the collage.',
    bothSub: 'You removed both images. Start with your photo, then pick the collage to put yourself in.',
    refNeed: 'a layout',
  },
  ideas: [
    {
      label: 'Post cull',
      isTemplate: true,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the posted-and-deleted layout, the large hero frame and the grid of near-identical outtakes.'),
      ],
    },
    {
      // The two words are part of the picture, so they are worth a blank of
      // their own — this is the one idea here that no other template has.
      label: 'Change the captions',
      isTemplate: false,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', and change the two captions to '),
        blank('captions', 'your two words', 'posted and deleted'),
        t('.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', and change the background to '),
        blank('bg2', 'your preferred background'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the character in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the pose and background.'),
      ],
    },
  ],
};

export const MARKED_UP_TEMPLATE: TemplateSpec = {
  // Scene: the reference IS the picture — its frame crops, selection
  // handles, colour dots, sticker and caption — and Photo 1 only supplies
  // the person standing inside it.
  referenceRole: 'scene',
  generatingStep: 'Marking up your photo',
  copy: {
    refTitle: 'Choose the layout',
    refSub: 'Replaces the layout you removed. You will be put into this image in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who goes into the layout.',
    bothSub: 'You removed both images. Start with your photo, then pick the layout to put yourself in.',
    refNeed: 'a layout',
  },
  examples: { caption: ['#main character', '#soft launch', '#no thoughts'] },
  ideas: [
    {
      // The caption blank is PREFILLED with the reference's own words, which
      // is what makes changing it optional: leave it alone and the sentence
      // asks for the caption that is already there.
      label: 'Marked up',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the crop frames, selection handles, colour dots and stickers exactly where they are, and set the caption to '),
        blank('caption', 'your caption', '#in my feelings'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the caption to '),
        blank('caption', 'your caption', '#in my feelings'),
        t(', keeping the font, size, position and layout.'),
      ],
    },
    {
      label: 'Replace visual elements',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and swap the marks and stickers for '),
        blank('marks', 'your preferred graphics'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the layout and the marks.'),
      ],
    },
  ],
};

export const MY_SPACE_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Building your scrapbook',
  copy: {
    refTitle: 'Choose the scrapbook',
    refSub: 'Replaces the scrapbook you removed. You will be put into this collage in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who goes into the scrapbook.',
    bothSub: 'You removed both images. Start with your photo, then pick the scrapbook to put yourself in.',
    refNeed: 'a scrapbook',
  },
  ideas: [
    {
      label: 'My space',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the paper backdrop, the doodled music note and arrow, the polka-dot cards and the sparkle lettering.'),
      ],
    },
    {
      label: 'Change the wording',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and change the handwritten wording to '),
        blank('wording', 'your words', 'welcome to my space'),
        t('.'),
      ],
    },
    {
      label: 'Replace visual elements',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and swap the doodles and keepsakes for '),
        blank('marks', 'your preferred graphics'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the scrapbook layout.'),
      ],
    },
  ],
};

export const HAMSTER_Y2K_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Turning you into hamsters',
  copy: {
    refTitle: 'Choose the layout',
    refSub: 'Replaces the layout you removed. Your photo will be rebuilt as this two-pane before/after.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. These are the people who get the hamster treatment.',
    bothSub: 'You removed both images. Start with your photo, then pick the layout to rebuild it in.',
    refNeed: 'a layout',
  },
  ideas: [
    {
      // The two panes are the whole point, and which pane holds what is the
      // one thing the model gets wrong if the sentence leaves it implied.
      label: 'Hamster Y2K',
      isTemplate: true,
      segments: [
        t('Replace the people in '),
        ref,
        t(' with the people in '),
        photo,
        t(', keeping the two-pane layout: the lower pane the photograph as it is, the upper pane the same scene and poses with the subjects as hamsters, and the Y2K stickers around them.'),
      ],
    },
    {
      label: 'Change overall style',
      isTemplate: false,
      segments: [
        t('Replace the people in '),
        ref,
        t(' with the people in '),
        photo,
        t(', keeping the two-pane layout but making the upper pane '),
        blank('creature', 'your preferred style', 'hamsters'),
        t(' instead.'),
      ],
    },
    {
      label: 'Replace visual elements',
      isTemplate: false,
      segments: [
        t('Replace the people in '),
        ref,
        t(' with the people in '),
        photo,
        t(', and swap the stickers for '),
        blank('marks', 'your preferred graphics'),
        t('.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the people in '),
        ref,
        t(' with the people in '),
        photo,
        t(', and change the background of both panes to '),
        blank('bg2', 'your preferred background'),
        t('.'),
      ],
    },
  ],
};

export const RAINBOW_PORTRAIT_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Painting your backdrop',
  copy: {
    refTitle: 'Choose the backdrop',
    refSub: 'Replaces the backdrop you removed. You will be put into this portrait in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who goes into the portrait.',
    bothSub: 'You removed both images. Start with your photo, then pick the backdrop to put yourself in.',
    refNeed: 'a backdrop',
  },
  ideas: [
    {
      label: 'Rainbow portrait',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the airbrushed rainbow-and-clouds backdrop, the portraits floating in the clouds and the flower meadow.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and change the painted backdrop to '),
        blank('bg2', 'your preferred backdrop'),
        t('.'),
      ],
    },
    {
      label: 'Change overall style',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', rendered as '),
        blank('style2', 'your preferred style', 'an airbrushed studio portrait'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the backdrop and the pose.'),
      ],
    },
  ],
};

export const ONE_PERCENT_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Draining your battery',
  copy: {
    refTitle: 'Choose the scene',
    refSub: 'Replaces the scene you removed. You will be put into this image in place of its character.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who runs out of battery.',
    bothSub: 'You removed both images. Start with your photo, then pick the scene to put yourself in.',
    refNeed: 'a scene',
  },
  examples: { battery: ['2%', '0%', '99%'] },
  ideas: [
    {
      // The battery reading is the joke, so it is a blank in the TEMPLATE
      // sentence rather than only in a follow-up idea — prefilled with the
      // reference's own 1%, so changing it is opt-in and leaving it is a
      // no-op.
      label: '1% energy',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the slumped pose in the corner, the charger cable and the glowing red battery sign, and set the battery to '),
        blank('battery', 'a battery level', '1%'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the battery reading to '),
        blank('battery', 'a battery level', '1%'),
        t(', keeping the neon style, size and position.'),
      ],
    },
    {
      label: 'Change overall style',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', rendered as '),
        blank('style2', 'your preferred style'),
        t(', keeping the battery sign.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and change the room to '),
        blank('bg2', 'your preferred setting'),
        t('.'),
      ],
    },
  ],
};

export const FRENCH_AFTERNOON_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Chasing the afternoon light',
  copy: {
    refTitle: 'Choose the scene',
    refSub: 'Replaces the scene you removed. You will be put into this image in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who goes into the scene.',
    bothSub: 'You removed both images. Start with your photo, then pick the scene to put yourself in.',
    refNeed: 'a scene',
  },
  ideas: [
    {
      label: 'French afternoon',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the low golden sun, the lens flare and sparkle, the stone wall and shuttered window, and the table setting.'),
      ],
    },
    {
      label: 'Change mood',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', with '),
        blank('mood', 'your preferred light', 'warm, low golden-hour'),
        t(' light.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and change the setting to '),
        blank('bg2', 'your preferred setting'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the light and the setting.'),
      ],
    },
  ],
};

export const SKETCH_JOURNAL_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Sketching your page',
  copy: {
    refTitle: 'Choose the page',
    refSub: 'Replaces the page you removed. You will be drawn onto this sketchbook page in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who gets sketched.',
    bothSub: 'You removed both images. Start with your photo, then pick the page to be drawn onto.',
    refNeed: 'a page',
  },
  examples: { subtitle: ['SUNDAY RUN CLUB', 'CITY WALK DIARIES', 'COFFEE CRAWL'] },
  ideas: [
    {
      // The subtitle under the masthead is the line people personalise, so
      // it is a blank in the template sentence, prefilled with the page's
      // own wording.
      label: 'Sketch journal',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the spiral sketchbook page, the hand-lettered masthead, the doodles and comic bubbles and the colour-palette column, and set the subtitle to '),
        blank('subtitle', 'your subtitle', 'GOLF DAY VIBES'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the subtitle to '),
        blank('subtitle', 'your subtitle', 'GOLF DAY VIBES'),
        t(', keeping the hand-lettered style, size and position.'),
      ],
    },
    {
      label: 'Replace visual elements',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and swap the doodles and comic bubbles for '),
        blank('marks', 'your preferred graphics'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the sketchbook page.'),
      ],
    },
  ],
};

export const PAPER_DOLL_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Cutting out your paper doll',
  copy: {
    refTitle: 'Choose the scene',
    refSub: 'Replaces the scene you removed. You will be cut out into this image in place of its subject.',
    photoTitle: 'Choose your photo',
    photoSub: 'Replaces Photo 1 you removed. This is the person who becomes the paper doll.',
    bothSub: 'You removed both images. Start with your photo, then pick the scene to be cut into.',
    refNeed: 'a scene',
  },
  ideas: [
    {
      label: 'Editorial de Papel',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', as a hand-drawn paper cut-out: crayon-and-pencil clothing on white paper with visible cut edges and a drop shadow, over the real photographed background.'),
      ],
    },
    {
      label: 'Change overall style',
      isTemplate: false,
      segments: [
        t('Change the overall style of '),
        ref,
        t(' to '),
        blank('style2', 'your preferred style', 'a hand-drawn paper cut-out'),
        t(', keeping the original composition and content.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', as a paper cut-out, and change the background to '),
        blank('bg2', 'your preferred background'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', as a paper cut-out wearing '),
        blank('outfit', 'your preferred outfit'),
        t('.'),
      ],
    },
  ],
};

// ----------------------------------------------------- character only
//
// The picture is fixed; only the person in it changes. No blank in the
// template sentence — there is nothing else of the reference's that a user
// would want to rewrite — so the default output is always the card they
// tapped, with them in it.

/** Picker copy shared by the scene templates below; only the noun differs. */
function sceneCopy(noun: string, who = 'This is the person who goes into it.'): TemplateCopy {
  return {
    refTitle: `Choose the ${noun}`,
    refSub: `Replaces the ${noun} you removed. You will be put into this image in place of its subject.`,
    photoTitle: 'Choose your photo',
    photoSub: `Replaces Photo 1 you removed. ${who}`,
    bothSub: `You removed both images. Start with your photo, then pick the ${noun} to put yourself in.`,
    refNeed: `a ${noun}`,
  };
}

/** Change background / Change outfit — the two follow-up chips every
 *  character template carries, worded for one person or several. */
function swapChips(keep: string, who: 'person' | 'people' = 'person'): TemplateIdea[] {
  const lead =
    who === 'person'
      ? [t('Replace the person in '), ref, t(' with '), photo]
      : [t('Replace the people in '), ref, t(' with the people in '), photo];
  return [
    {
      label: 'Change background',
      isTemplate: false,
      segments: [...lead, t(', and change the background to '), blank('bg2', 'your preferred background'), t('.')],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [...lead, t(', dressed in '), blank('outfit', 'your preferred outfit'), t(`, keeping ${keep}.`)],
    },
  ];
}

export const CRAYON_CANYON_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Scribbling over the canyon',
  copy: sceneCopy('scene'),
  ideas: [
    {
      label: 'Crayon canyon',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', sitting on the rock reading, keeping the photographed canyon and the crayon scribbles drawn over it: the outlined clouds, the colour streaks across the cliffs, the scribbled rocks and the doodled flowers.'),
      ],
    },
    ...swapChips('the pose and the crayon scribbles'),
  ],
};

export const SKETCHBOOK_ADORATION_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Filling the sketchbook',
  copy: sceneCopy('page', 'This is the person drawn all over the page.'),
  ideas: [
    {
      // Every figure on the page is the same person, and the model draws
      // one new face among old ones unless the sentence says ALL of them.
      label: 'Sketchbook adoration',
      isTemplate: true,
      segments: [
        t('Replace every illustrated figure in '),
        ref,
        t(' with '),
        photo,
        t(', so the whole page is drawn of them, keeping the fashion-illustration style, the many poses and outfits, the lipstick marks, hearts and handwritten notes on white paper.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace every illustrated figure in '),
        ref,
        t(' with '),
        photo,
        t(', drawn in '),
        blank('outfit', 'your preferred outfits'),
        t(', keeping the page layout and the notes.'),
      ],
    },
    {
      label: 'Change overall style',
      isTemplate: false,
      segments: [
        t('Replace every illustrated figure in '),
        ref,
        t(' with '),
        photo,
        t(', drawn as '),
        blank('style2', 'your preferred style', 'fashion illustrations'),
        t(', keeping the page layout.'),
      ],
    },
  ],
};

export const CHROME_STARS_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Polishing the chrome stars',
  copy: sceneCopy('frame'),
  ideas: [
    {
      label: 'Chrome stars',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', as a black-and-white close-up inside the film-negative frame, keeping the dusty-blue backdrop and the scattered chrome stars.'),
      ],
    },
    {
      label: 'Change background',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and change the backdrop colour to '),
        blank('bg2', 'your preferred colour'),
        t(', keeping the film frame and the chrome stars.'),
      ],
    },
    {
      label: 'Replace visual elements',
      isTemplate: false,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', and swap the chrome stars for '),
        blank('marks', 'your preferred graphics'),
        t('.'),
      ],
    },
  ],
};

export const BIG_HEAD_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Inflating your head',
  copy: sceneCopy('scene'),
  ideas: [
    {
      label: 'Big head',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(' as a big-head caricature — an oversized head on a small body, mid-stride — keeping the airport runway, the plane overhead, the wide-angle lens and the bright sky.'),
      ],
    },
    ...swapChips('the big-head proportions and the runway'),
  ],
};

export const SKYLINE_PERCH_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Climbing the tower',
  copy: sceneCopy('scene'),
  ideas: [
    {
      // "The woman", not "the person": the two figures behind her are part
      // of the scene and stay as they are.
      label: 'Skyline perch',
      isTemplate: true,
      segments: [
        t('Replace the seated woman in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the drink in hand, the two masked climbers behind, the antenna mast, the grated platform and the city far below.'),
      ],
    },
    {
      label: 'Change time of day',
      isTemplate: false,
      segments: [
        t('Replace the seated woman in '),
        ref,
        t(' with '),
        photo,
        t(', with the sky at '),
        blank('mood', 'your preferred time of day', 'sunset'),
        t('.'),
      ],
    },
    {
      label: 'Change outfit',
      isTemplate: false,
      segments: [
        t('Replace the seated woman in '),
        ref,
        t(' with '),
        photo,
        t(', dressed in '),
        blank('outfit', 'your preferred outfit'),
        t(', keeping the tower and the city.'),
      ],
    },
  ],
};

export const GRAD_TUNGTUNG_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Posing with your grad buddy',
  copy: sceneCopy('scene'),
  ideas: [
    {
      // The wooden figure is the joke and must survive; only the graduate
      // is the user.
      label: 'Grad & Tung Tung',
      isTemplate: true,
      segments: [
        t('Replace the graduate in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the cap, gown and bouquet, the campus path, and the tall wooden character with big eyes standing beside them with its arm around their shoulder.'),
      ],
    },
    {
      label: 'Change the buddy',
      isTemplate: false,
      segments: [
        t('Replace the graduate in '),
        ref,
        t(' with '),
        photo,
        t(', and replace the wooden character with '),
        blank('buddy', 'your preferred character'),
        t(', keeping the arm around their shoulder.'),
      ],
    },
    ...swapChips('the wooden character beside them'),
  ],
};

export const SOFT_FILM_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Developing your film',
  copy: sceneCopy('collage', 'These are the people who go into it.'),
  ideas: [
    {
      label: 'Soft film',
      isTemplate: true,
      segments: [
        t('Replace the couple in '),
        ref,
        t(' with the people in '),
        photo,
        t(', keeping the two story frames side by side — the held hands against the mountains, and the three dancing shots on the hillside — with the soft, faded film look.'),
      ],
    },
    ...swapChips('the soft film look', 'people'),
  ],
};

// ------------------------------------------------ character and text
//
// The person changes AND a piece of the picture's own text is the user's to
// rewrite. The text is a blank in the TEMPLATE sentence (TEMPLATES.md, "Put
// the blank in the TEMPLATE sentence"), prefilled with what the reference
// already says, so leaving it alone is a no-op. Each also has a "Change
// text" chip that rewrites the text alone, sharing the blank's key so what
// was typed carries across.

export const PHOTO_STACK_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Clipping up your photos',
  copy: sceneCopy('collage', 'This is the person in both photos.'),
  examples: { letters: ['LOVE', 'PARIS', 'SUMMER'] },
  ideas: [
    {
      label: 'Photo stack',
      isTemplate: true,
      segments: [
        t('Replace the person in both stacked photos in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the metal clip, the green shelves, the pennants, the torn receipt and the stars, and make the cut-out letters down the left spell '),
        blank('letters', 'your word', 'FIFA'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', make the cut-out letters down the left spell '),
        blank('letters', 'your word', 'FIFA'),
        t(', keeping their ransom-note style and position.'),
      ],
    },
    ...swapChips('the collage layout'),
  ],
};

export const RETRO_BADGE_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Stamping your enamel pin',
  copy: sceneCopy('poster'),
  examples: { caption: ['SUNDAY CLUB — 2026', 'MAYA — EST. 1999', 'CITY GIRL — 2026'] },
  ideas: [
    {
      // Two panes that depend on each other: the pin is a drawing OF the
      // photo below it, so both have to change together.
      label: 'Enamel pin',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(' in both panes: the lower pane the photograph of them in the same crouched pose, the upper pane an enamel pin drawn of that same photo on blue felt, captioned '),
        blank('caption', 'your caption', 'TAMA DENSHA — 2026'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the caption under the pin to '),
        blank('caption', 'your caption', 'TAMA DENSHA — 2026'),
        t(', keeping the font, size and position.'),
      ],
    },
    ...swapChips('the pose, so the pin still matches the photo'),
  ],
};

/** The banner's default wording. Deliberately NOT the reference's own: the
 *  source images carry song lyrics, which are not ours to ship as copy. A
 *  line anyone would hang off a tower, and short enough for three lines of
 *  banner lettering. */
const BANNER_DEFAULT = 'Main character energy';
const BANNER_EXAMPLES = ['Out of office, permanently', 'Happy birthday, Maya', 'Sorry I missed your call'];

export const ROOFTOP_BANNER_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Dropping your banner',
  copy: sceneCopy('scene'),
  examples: { banner: BANNER_EXAMPLES },
  ideas: [
    {
      label: 'Banner drop',
      isTemplate: true,
      segments: [
        t('Replace the person standing on the mast in '),
        ref,
        t(' with '),
        photo,
        t(', keeping the high-rise, the antenna mast and the black banner hanging from it, and write '),
        blank('banner', 'your banner text', BANNER_DEFAULT),
        t(' on the banner in the same white hand-painted lettering.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the words on the black banner to '),
        blank('banner', 'your banner text', BANNER_DEFAULT),
        t(', keeping the white hand-painted lettering and the angle of the banner.'),
      ],
    },
    ...swapChips('the mast and the banner'),
  ],
};

/** Banner drop's second page: the same shot with two figures already on the
 *  mast, where the picture stays exactly as it is and only the banner is
 *  the user's. Nothing of theirs is needed — see `referenceIsPhoto`. */
export const ROOFTOP_BANNER_TEXT_TEMPLATE: TemplateSpec = {
  referenceIsPhoto: true,
  generatingStep: 'Repainting your banner',
  copy: {
    refTitle: 'Choose the scene',
    refSub: 'Replaces the scene you removed. Its banner is the one that gets rewritten.',
    photoTitle: 'Choose the scene',
    photoSub: 'Replaces Photo 1 you removed. This is the picture whose banner is rewritten.',
    bothSub: 'You removed the scene. Pick the picture whose banner you want to rewrite.',
    refNeed: 'a scene',
  },
  examples: { banner: BANNER_EXAMPLES },
  ideas: [
    {
      label: 'Banner drop',
      isTemplate: true,
      segments: [
        t('In '),
        photo,
        t(', change the words on the black banner to '),
        blank('banner', 'your banner text', BANNER_DEFAULT),
        t(', in the same white hand-painted lettering, keeping everything else exactly as it is.'),
      ],
    },
  ],
};

export const TRAINER_CARD_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Printing your trainer card',
  copy: sceneCopy('scene'),
  examples: { cardName: ['Coffee Trainer', 'Gym Leader Maya', 'Weekend Champion'] },
  ideas: [
    {
      // The person appears twice — photographed, and illustrated on the
      // card — and the card is only funny if both are the user.
      label: 'Trainer card',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(', both the photographed person and their illustration on the holographic trainer card, keeping the ice cream, the street and the card layout, and title the card '),
        blank('cardName', 'your card name', "Eevee's Partner"),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the title of the trainer card to '),
        blank('cardName', 'your card name', "Eevee's Partner"),
        t(', keeping the card font and layout.'),
      ],
    },
    ...swapChips('the trainer card'),
  ],
};

export const PROFILE_BREAKOUT_TEMPLATE: TemplateSpec = {
  referenceRole: 'scene',
  generatingStep: 'Tearing through your profile',
  copy: sceneCopy('profile'),
  examples: {
    username: ['maya.jpg', 'sam.wav', 'not.a.bot'],
    bio: ['coffee first, then everything else', 'chasing golden hour', 'professional overthinker'],
  },
  ideas: [
    {
      label: 'Profile breakout',
      isTemplate: true,
      segments: [
        t('Replace the person in '),
        ref,
        t(' with '),
        photo,
        t(' everywhere they appear — bursting through the torn paper, the profile picture, the highlight circles and the grid — keeping the profile layout, with the username '),
        blank('username', 'your username', 'lianne'),
        t(' and the bio '),
        blank('bio', 'your bio', 'music, fashion & everything in between'),
        t('.'),
      ],
    },
    {
      label: 'Change text',
      isTemplate: false,
      segments: [
        t('In '),
        ref,
        t(', change the username to '),
        blank('username', 'your username', 'lianne'),
        t(' and the bio to '),
        blank('bio', 'your bio', 'music, fashion & everything in between'),
        t(', keeping the profile layout.'),
      ],
    },
    ...swapChips('the torn-paper breakout'),
  ],
};

const DEFAULT_COPY: TemplateCopy = {
  refTitle: 'Choose a style reference',
  refSub: 'Replaces the reference you removed. Your photo will be restyled to look like this image.',
  photoTitle: 'Choose the photo to edit',
  photoSub: 'Replaces Photo 1 you removed. This is the photo the template changes.',
  bothSub: 'You removed both images. Start with the photo the template changes, then pick a style reference.',
  refNeed: 'a style reference',
};

/** The ordinary editor's composer — the same prompt box as a template's,
 *  minus the template: no sentence to guide, so it starts (and stays) in
 *  full-text mode, and every attachment after Photo 1 is an extra, numbered
 *  from Photo 2. The one thing a template adds on top is the guided
 *  sentence, locked until the user taps "Edit as text". */
export const FREE_EDIT_SPEC: TemplateSpec = {
  generatingStep: 'Editing your photo',
  copy: DEFAULT_COPY,
  ideas: [{ label: 'Edit', isTemplate: false, segments: [] }],
};

function lowerFirst(s: string): string {
  return s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s;
}

/** The spec for a style the catalogue carries no template data for — every
 *  seed style except the two above. One idea, the style's own prompt as
 *  fixed text around the user's photo, and the reference tag only when the
 *  style actually has a reference image to attach. */
export function defaultTemplateSpec(name: string, prompt: string, hasReference: boolean): TemplateSpec {
  const sentence = prompt.replace(/[.\s]+$/, '');
  const segments: TemplateSegment[] = hasReference
    ? [t('In '), photo, t(`, ${lowerFirst(sentence)}, in the style of `), ref, t('.')]
    : [t('In '), photo, t(`, ${lowerFirst(sentence)}.`)];
  return {
    generatingStep: `Applying ${name}`,
    copy: DEFAULT_COPY,
    ideas: [{ label: name, isTemplate: true, segments }],
  };
}

// -------------------------------------------------------- guided sentence

export type BlankValues = Record<string, string>;

/** A blank's current value: what was typed for its key, else its default. */
export function blankValue(segment: Extract<TemplateSegment, { kind: 'blank' }>, values: BlankValues): string {
  return values[segment.key] ?? segment.defaultValue;
}

/** Slots an idea's sentence mentions, in sentence order, de-duplicated. */
export function slotsUsedBy(segments: TemplateSegment[]): number[] {
  const out: number[] = [];
  for (const s of segments) {
    if (s.kind !== 'image') continue;
    const slot = slotForRole(s.role);
    if (!out.includes(slot)) out.push(slot);
  }
  return out;
}

export function blanksOf(segments: TemplateSegment[]): Extract<TemplateSegment, { kind: 'blank' }>[] {
  return leafSegments(segments).filter((s): s is Extract<TemplateSegment, { kind: 'blank' }> => s.kind === 'blank');
}

/** Every blank non-empty. */
export function allBlanksFilled(segments: TemplateSegment[], values: BlankValues): boolean {
  return blanksOf(segments).every((s) => blankValue(s, values).trim().length > 0);
}

/** The guided sentence as plain text, images as their slot mentions — what
 *  "Edit as text" converts to (§"Normalizing the prompt" rule 2), and what a
 *  guided send serialises from. Blank values are written in as plain text;
 *  an empty one as its bracketed placeholder, so nothing silently vanishes
 *  from the sentence. */
export function composeText(segments: TemplateSegment[], values: BlankValues, inputs?: TemplateInput[]): string {
  return segments
    .map((s) => {
      if (s.kind === 'text') return s.text;
      if (s.kind === 'image') return mentionFor(slotForRole(s.role));
      if (s.kind === 'optional') {
        // Present only when its input has a value (a default counts).
        return resolveValue(s.key, values, inputs).length > 0 ? composeText(s.segments, values, inputs) : '';
      }
      const input = inputFor(inputs, s.key);
      if (s.kind === 'blank' && !input) {
        const v = blankValue(s, values).trim();
        return v.length > 0 ? v : `[${s.placeholder}]`;
      }
      const v = resolveValue(s.key, values, inputs, s.kind === 'blank' ? s.defaultValue : '');
      if (v.length > 0) return v;
      // Empty: a required field keeps its bracketed placeholder, so nothing
      // silently vanishes from the sentence; an optional one is left out.
      return input && !input.required ? '' : `[${s.placeholder}]`;
    })
    .join('');
}

/** `segments` with every optional fragment's own segments spliced in where it
 *  stood. The guided sentence draws these (an optional fragment's field is how
 *  the person fills it in), and its field indices refer to THIS array. */
export function expandOptional(segments: TemplateSegment[]): TemplateSegment[] {
  return segments.flatMap((s) => (s.kind === 'optional' ? s.segments : [s]));
}

/** Everything wrong with a spec, for the publish script; empty is publishable. */
export function validateSpec(spec: TemplateSpec, requires?: readonly string[]): string[] {
  return validateTemplateSpec(spec, composeText, requires);
}

/** The reason Generate is off for a declared input, or null. */
export { inputIssue };

/** Guided-mode layout tokens. React Native cannot put a TextInput inside a
 *  Text run, so the sentence is laid out as a wrapping row of word, tag and
 *  blank boxes; splitting text into words is what lets it wrap between them
 *  like a paragraph. `spaceAfter` carries the inter-word space explicitly —
 *  a trailing space inside a Text is not reliably measured on iOS. */
export type SentenceToken =
  | { kind: 'word'; text: string; spaceAfter: boolean }
  | { kind: 'image'; role: ImageRole; spaceAfter: boolean }
  | { kind: 'blank'; segmentIndex: number; spaceAfter: boolean }
  | { kind: 'list'; segmentIndex: number; spaceAfter: boolean };

export function tokenizeSentence(input: TemplateSegment[]): SentenceToken[] {
  // Indices refer to the expanded sentence; callers index into
  // `expandOptional(segments)` too.
  const segments = expandOptional(input);
  const tokens: SentenceToken[] = [];
  const markSpace = () => {
    const last = tokens[tokens.length - 1];
    if (last) last.spaceAfter = true;
  };
  segments.forEach((s, segmentIndex) => {
    if (s.kind === 'image') {
      tokens.push({ kind: 'image', role: s.role, spaceAfter: false });
      return;
    }
    if (s.kind === 'blank') {
      tokens.push({ kind: 'blank', segmentIndex, spaceAfter: false });
      return;
    }
    if (s.kind === 'list') {
      tokens.push({ kind: 'list', segmentIndex, spaceAfter: false });
      return;
    }
    if (s.kind === 'optional') return; // expanded above
    const text = s.text;
    if (/^\s/.test(text)) markSpace();
    const words = text.split(/\s+/).filter((w) => w.length > 0);
    words.forEach((word, i) => {
      const isLast = i === words.length - 1;
      tokens.push({ kind: 'word', text: word, spaceAfter: !isLast || /\s$/.test(text) });
    });
  });
  return tokens;
}

/** The "FILLS THIS SPOT IN YOUR PROMPT" excerpt (1j): about four words
 *  before the image tag and three after, with an ellipsis where it was cut.
 *  Returns null when the sentence does not mention that image at all. */
export function promptExcerpt(
  segments: TemplateSegment[],
  role: ImageRole,
  values: BlankValues
): { before: string; after: string } | null {
  const index = segments.findIndex((s) => s.kind === 'image' && s.role === role);
  if (index < 0) return null;
  const plain = (s: TemplateSegment): string => {
    if (s.kind === 'text') return s.text;
    if (s.kind === 'image') return roleLabel(s.role);
    if (s.kind === 'optional') return s.segments.map(plain).join('');
    if (s.kind === 'list') return resolveValue(s.key, values, undefined) || s.placeholder;
    return blankValue(s, values).trim() || s.placeholder;
  };
  const beforeWords = segments.slice(0, index).map(plain).join('').trim().split(/\s+/).filter(Boolean);
  const afterWords = segments.slice(index + 1).map(plain).join('').trim().split(/\s+/).filter(Boolean);
  const before = (beforeWords.length > 4 ? '… ' : '') + beforeWords.slice(-4).join(' ');
  const joinsTight = afterWords.length > 0 && /^[,.;:]/.test(afterWords[0]);
  const after =
    (afterWords.length > 0 && !joinsTight ? ' ' : '') +
    afterWords.slice(0, 3).join(' ') +
    (afterWords.length > 3 ? ' …' : '');
  return { before, after };
}

// ------------------------------------------------------------ full text

const MENTION_RE = /@Photo (\d+)/g;

export interface MentionRange {
  slot: number;
  start: number;
  end: number;
}

/** Every "@Photo N" in a full-text prompt, in text order. */
export function findMentions(text: string): MentionRange[] {
  const out: MentionRange[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const start = m.index ?? 0;
    out.push({ slot: Number(m[1]), start, end: start + m[0].length });
  }
  return out;
}

/** Mentions are atomic (§"Normalizing the prompt" rule 4): a backspace that
 *  lands inside "@Photo 2" deletes the whole mention, not one character of
 *  it. React Native's TextInput has no inline chips, so this is done on the
 *  text itself — given the previous and the proposed value, a deletion that
 *  cuts partway into a mention is widened to take the mention whole.
 *  Insertions (and anything else) pass through untouched. */
export function applyAtomicMentions(prev: string, next: string): string {
  if (next.length >= prev.length) return next;
  let start = 0;
  while (start < next.length && prev[start] === next[start]) start++;
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (prevEnd > start && nextEnd > start && prev[prevEnd - 1] === next[nextEnd - 1]) {
    prevEnd--;
    nextEnd--;
  }
  // A pure deletion of prev[start, prevEnd). Anything that also inserted
  // text is a replacement — leave it to the user.
  if (nextEnd !== start) return next;
  let delStart = start;
  let delEnd = prevEnd;
  for (const m of findMentions(prev)) {
    const overlaps = m.start < delEnd && m.end > delStart;
    const whole = m.start >= delStart && m.end <= delEnd;
    if (overlaps && !whole) {
      delStart = Math.min(delStart, m.start);
      delEnd = Math.max(delEnd, m.end);
    }
  }
  if (delStart === start && delEnd === prevEnd) return next;
  return prev.slice(0, delStart) + prev.slice(delEnd);
}

// ----------------------------------------------------------- serialising

export interface SlotImage {
  uri: string;
}

/** slot number -> the image in it, or null for a slot the user emptied. */
export type SlotMap = Record<number, SlotImage | null>;

export interface SerializedPrompt {
  /** The model-facing sentence, every "@Photo N" rewritten to "image K". */
  prompt: string;
  /** Local uris of the reference images, in the order the server numbers
   *  them (image 2, 3 … or 3, 4 … with a mask). Slot 1 is never here — it
   *  is the project's own source version. */
  referenceUris: string[];
  /** The slots behind `referenceUris`, in the same order. */
  referenceSlots: number[];
  /** Slot 1 plus every reference sent. */
  imageCount: number;
  /** Mentioned slots with nothing in them. Non-empty means Send must stay
   *  disabled (rule 7). */
  missingSlots: number[];
}

/** Resolves a full-text prompt against the slots at send time (rules 5, 7, 8).
 *
 *  The server numbers images as the source first (image 1), then — only
 *  when a brush mask is sent — the marked copy of the source (image 2), then
 *  the references in the order they were given (backend
 *  app/prompting/builder.py). So references are ordered by FIRST MENTION,
 *  then any attached-but-unmentioned ones in slot order, and each mention is
 *  rewritten to the index its image will actually have on the wire. A
 *  mention of a slot number that was never attached is left as plain text:
 *  there is no image it could mean. */
export function serializePrompt(
  text: string,
  slots: SlotMap,
  options: { hasMask: boolean; leadSlot?: number }
): SerializedPrompt {
  const known = (slot: number) => Object.prototype.hasOwnProperty.call(slots, slot);
  const mentions = findMentions(text).filter((m) => known(m.slot));
  const missing: number[] = [];
  const order: number[] = [];
  for (const m of mentions) {
    if (!slots[m.slot]) {
      if (!missing.includes(m.slot)) missing.push(m.slot);
      continue;
    }
    if (m.slot !== PHOTO_SLOT && !order.includes(m.slot)) order.push(m.slot);
  }
  const unmentioned = Object.keys(slots)
    .map(Number)
    .filter((slot) => slot !== PHOTO_SLOT && slots[slot] && !order.includes(slot))
    .sort((a, b) => a - b);
  let refs = [...order, ...unmentioned];
  // A slot that must be the first reference whatever the sentence mentions
  // first — a scene template's scene, which the server frames as "image 2".
  const lead = options.leadSlot;
  if (lead !== undefined && lead !== PHOTO_SLOT && slots[lead] && refs.includes(lead)) {
    refs = [lead, ...refs.filter((slot) => slot !== lead)];
  }
  refs = refs.slice(0, MAX_REFERENCE_IMAGES);
  const firstRefIndex = options.hasMask ? 3 : 2;
  const indexFor = (slot: number): number | null => {
    if (slot === PHOTO_SLOT) return 1;
    const i = refs.indexOf(slot);
    return i < 0 ? null : firstRefIndex + i;
  };
  const prompt = text
    .replace(MENTION_RE, (whole, n: string) => {
      const slot = Number(n);
      if (!known(slot)) return whole;
      const index = indexFor(slot);
      return index === null ? `[upload Photo ${slot}]` : `image ${index}`;
    })
    .trim();
  return {
    prompt,
    referenceUris: refs.map((slot) => (slots[slot] as SlotImage).uri),
    referenceSlots: refs,
    imageCount: 1 + refs.length,
    missingSlots: missing,
  };
}

/** A template send resolved for the wire: the serialised prompt plus the
 *  `reference_role` to send with it. A scene template sends `scene` only
 *  when its scene really is the first reference going out — never with a
 *  brush mask (the server rejects that pair: the mask is painted on Photo 1,
 *  which a scene edit is not changing) and never once the user has removed
 *  the scene, when the edit is an ordinary one of Photo 1. */
export function resolveTemplateSend(
  spec: TemplateSpec,
  text: string,
  slots: SlotMap,
  options: { hasMask: boolean }
): SerializedPrompt & { referenceRole: ReferenceRole } {
  const wantsScene = spec.referenceRole === 'scene' && !options.hasMask;
  const wantsCouple = spec.referenceRole === 'couple' && !options.hasMask;
  const serialized = serializePrompt(text, slots, {
    hasMask: options.hasMask,
    // The reference always goes before the partner's photo, whatever the
    // sentence mentions first: the server numbers them in that order.
    leadSlot: wantsScene || wantsCouple ? REFERENCE_SLOT : undefined,
  });
  let referenceRole: ReferenceRole = 'style';
  if (wantsScene && serialized.referenceSlots[0] === REFERENCE_SLOT) referenceRole = 'scene';
  // A couple is only a couple with both pictures on the wire; with either one
  // missing it would frame a picture the model was not given.
  if (wantsCouple && serialized.referenceSlots[0] === REFERENCE_SLOT && serialized.referenceSlots[1] === PARTNER_SLOT) {
    referenceRole = 'couple';
  }
  return { ...serialized, referenceRole };
}

/** A human label for history rows and the result screen — the full-text
 *  sentence with its mentions spelled as the user saw them. */
export function displayLabel(text: string): string {
  return text.replace(MENTION_RE, 'Photo $1').trim();
}
