// mobile/src/domain/styleCatalog.ts
//
// The style gallery's content model, and the bundled seed Home falls back
// to. Pure data — no I/O, no React (ADR-003 C1).
//
// `Design/design_handoff_home_rn/README.md` §"Content model" specifies a
// remote-configured catalogue, cached on disk, shipped with a small bundled
// seed "so Home is never empty on first launch with no network". Only the
// seed exists today: there is no catalogue endpoint on the backend, and
// `state/styleCatalogStore.ts` is where the remote fetch will be wired in.
//
// TWO DEPARTURES from the handoff's own type, both deliberate:
//
//   * `layout` carries FOUR values, not three. The handoff's `'wide'` covers
//     two visibly different cards — 206x154 with the caption in a bottom
//     gradient (Trending), and 143x190 with the caption below the card
//     (Restore) — and nothing in the type says which a row gets. Splitting
//     out `'compare'` names the second rather than deriving it from the row's
//     position, which is what "rows alternate shapes" would otherwise mean.
//   * `description` is on `Style`, not just on the detail screen. The
//     handoff asks for "one-line description per style, <= 90 characters"
//     under §"Still needed besides images"; it is part of a style, so it
//     lives with one.
//
// Every `beforeUri` / `afterUri` / `heroUri` below is `null`: no masters have
// been delivered. `design/components/PlaceholderImage.tsx` draws the
// handoff's hatch wherever one is missing.

import {
  BIG_HEAD_TEMPLATE,
  CHARACTER_SWAP_TEMPLATE,
  CHROME_STARS_TEMPLATE,
  CRAYON_CANYON_TEMPLATE,
  GRAD_TUNGTUNG_TEMPLATE,
  PHOTO_STACK_TEMPLATE,
  PROFILE_BREAKOUT_TEMPLATE,
  RETRO_BADGE_TEMPLATE,
  ROOFTOP_BANNER_TEMPLATE,
  ROOFTOP_BANNER_TEXT_TEMPLATE,
  SKETCHBOOK_ADORATION_TEMPLATE,
  SKYLINE_PERCH_TEMPLATE,
  SOFT_FILM_TEMPLATE,
  TRAINER_CARD_TEMPLATE,
  FLUTED_GLASS_TEMPLATE,
  FRENCH_AFTERNOON_TEMPLATE,
  HAMSTER_Y2K_TEMPLATE,
  MARKED_UP_TEMPLATE,
  MY_SPACE_TEMPLATE,
  ONE_PERCENT_TEMPLATE,
  PAPER_DOLL_TEMPLATE,
  POST_CULL_TEMPLATE,
  RAINBOW_PORTRAIT_TEMPLATE,
  SKETCH_JOURNAL_TEMPLATE,
  defaultTemplateSpec,
} from './templates';
import type { TemplateSpec } from './templates';

/** How a category's row is laid out. See the departure note above. */
export type CategoryLayout =
  /** 206x154 before/after, caption in a bottom gradient overlay. */
  | 'wide'
  /** 143x190 before/after, caption below the card. */
  | 'compare'
  /** 118pt-wide 3:4 portraits, three-up, caption below. */
  | 'scroller'
  /** Two-up grid at `grid.projects` metrics, caption below. */
  | 'grid';

export interface Style {
  id: string;
  name: string;
  /** What gets sent to the model when the style is applied — for a style
   *  without `template` data. A templated style's prompt is its first
   *  idea's sentence (domain/templates.ts); see `templateFor`. */
  prompt: string;
  /** Guided-editor data: idea chips, their sentences, picker copy.
   *  Absent for most seed styles, which get `defaultTemplateSpec`. */
  template?: TemplateSpec;
  /** <= 90 characters. Shown under the name on the style detail screen. */
  description: string;
  beforeUri: string | null;
  afterUri: string | null;
  heroUri: string | null;
  /** Extra reference images beyond `heroUri`, in order — the style detail
   *  screen pages through `[heroUri, ...exampleUris]`. Filled in by
   *  state/styleCatalogStore.ts from assets/templates, same as `heroUri`;
   *  empty for a style with a single reference, which is most of them. */
  exampleUris: string[];
  /** Further pages of this style on the detail screen that are each a
   *  template of their OWN — unlike `exampleUris`, which are illustration.
   *  Whichever page is showing when the user taps "Use this style" is the
   *  one used. Never listed on Home; reachable by id through `findStyle`,
   *  so every screen downstream of the detail screen treats a variant like
   *  any other style. */
  variants?: Style[];
  /** Server-owned. The client NEVER computes a price — this is quoted in the
   *  UI and re-quoted by the server at generate time, which is the number
   *  that is actually charged. */
  creditCost: number;
  pro: boolean;
  /** Other categories (by id) this template is also shown in, besides the one
   *  it belongs to. Set by the catalogue; absent for the bundled templates. */
  tags?: string[];
}

export interface Category {
  id: string;
  name: string;
  layout: CategoryLayout;
  styles: Style[];
  /** Findable by id, but not a row on Home. */
  hiddenOnHome?: boolean;
}

/** Whether a row's caption sits under the card rather than over it. */
export function captionBelowCard(layout: CategoryLayout): boolean {
  return layout !== 'wide';
}

/** Whether a card in this row is split into a before/after pair. */
export function isComparisonLayout(layout: CategoryLayout): boolean {
  return layout === 'wide' || layout === 'compare';
}

function style(
  id: string,
  name: string,
  description: string,
  prompt: string,
  pro = false,
  creditCost = 20
): Style {
  return { id, name, description, prompt, beforeUri: null, afterUri: null, heroUri: null, exampleUris: [], creditCost, pro };
}

/** The template a style runs as — its own data when it has some, otherwise
 *  one idea built from its prompt. */
/** The portrait template Profile's "Generate with AI" opens
 *  (Design/design_handoff_profile 4d: "Fluted glass is shown as the
 *  example"). A 'style'-role template — the reference sets the look and the
 *  person's selfie is the subject — which is what a profile photo needs. */
export const PROFILE_PHOTO_STYLE_ID = 'fluted-glass';

export function templateFor(s: Style): TemplateSpec {
  return s.template ?? defaultTemplateSpec(s.name, s.prompt, s.heroUri !== null);
}

/** The bundled seed. Category names and the Pro flags are PLACEHOLDERS —
 *  the handoff's §"Open decisions" 3 has the final taxonomy outstanding, and
 *  §"Assets still needed" wants 12-20 styles, at least 4 per category across
 *  4 categories, which is what this is sized to. Nothing here is final copy.
 *
 *  The layouts deliberately alternate (scroller, wide, scroller, compare,
 *  scroller) —
 *  §1 "Rows alternate shapes so the page has a rhythm: do not make every row
 *  identical." */
/** The bundled templates. Each has a real reference image
 *  (src/assets/templates); `heroUri` is filled in by state/styleCatalogStore.ts
 *  once the bundled image has a local file, and doubles as the card image.
 *  Which category each is in, and which others it is tagged into, is
 *  `PLACEMENT` below. */
const BUNDLED_TEMPLATES: Style[] = [
  {
    ...style(
      'character-swap',
      'Character swap',
      'Puts you in place of the character in the scene, keeping its style, composition and background.',
      'Replace the character in the reference scene with the subject of the photo'
    ),
    template: CHARACTER_SWAP_TEMPLATE,
  },
  {
    ...style(
      'post-cull',
      'Post cull',
      'The one you posted, beside the grid of near-identical ones you deleted.',
      'Place the subject into a posted-and-deleted camera-roll collage'
    ),
    template: POST_CULL_TEMPLATE,
  },
  {
    ...style(
      'marked-up',
      'Marked up',
      'Your photo as an editorial mock-up: crop frames, selection handles, colour dots and a caption.',
      'Place the subject into a marked-up editorial layout with crop frames and a caption'
    ),
    template: MARKED_UP_TEMPLATE,
  },
  {
    ...style(
      'my-space',
      'My space',
      'A paper scrapbook page of you, with doodles, polka-dot cards and sparkle lettering.',
      'Place the subject into a paper scrapbook collage with doodles and keepsake cards'
    ),
    template: MY_SPACE_TEMPLATE,
  },
  {
    ...style(
      'hamster-y2k',
      'Hamster Y2K',
      'Your photo twice over: the shot as you took it, and the same scene with everyone as hamsters.',
      'Rebuild the photo as a two-pane before/after with the subjects as hamsters and Y2K stickers'
    ),
    template: HAMSTER_Y2K_TEMPLATE,
  },
  {
    ...style(
      'rainbow-portrait',
      'Rainbow portrait',
      'The airbrushed mall-studio treatment: painted rainbow, cloud portraits and a flower meadow.',
      'Place the subject into an airbrushed rainbow-and-clouds studio portrait'
    ),
    template: RAINBOW_PORTRAIT_TEMPLATE,
  },
  {
    ...style(
      'one-percent',
      '1% energy',
      'You, slumped in the corner by the charger, under a glowing battery sign you can set.',
      'Place the subject slumped in a corner under a glowing low-battery sign'
    ),
    template: ONE_PERCENT_TEMPLATE,
  },
  {
    ...style(
      'french-afternoon',
      'French afternoon',
      'Low golden sun, lens flare and a stone-walled table — the afternoon everyone posts.',
      'Place the subject into a sunlit French afternoon scene with lens flare'
    ),
    template: FRENCH_AFTERNOON_TEMPLATE,
  },
  {
    ...style(
      'sketch-journal',
      'Sketch journal',
      'You drawn onto a spiral sketchbook page, with doodles, comic bubbles and a colour palette.',
      'Draw the subject onto a vintage street sketch journal page with doodles and annotations'
    ),
    template: SKETCH_JOURNAL_TEMPLATE,
  },
  {
    // Two reference images (assets/templates/paper-doll{,-2}.jpg). The
    // first is the one attached to an edit; the second is illustration,
    // paged through on the style detail screen.
    ...style(
      'paper-doll',
      'Editorial de Papel',
      'You cut out of paper and crayon, dropped onto a real photographed scene.',
      'Render the subject as a hand-drawn paper cut-out over a photographed background'
    ),
    template: PAPER_DOLL_TEMPLATE,
  },
  // ---- Character only: the picture stays, the person changes.
  {
    ...style(
      'crayon-canyon',
      'Crayon canyon',
      'You reading on a canyon ledge, with crayon clouds and scribbles drawn over the photo.',
      'Place the subject into a canyon photo with crayon scribbles drawn over it'
    ),
    template: CRAYON_CANYON_TEMPLATE,
  },
  {
    ...style(
      'sketchbook-adoration',
      'Sketchbook adoration',
      'A whole sketchbook page of you: every pose, every outfit, hearts and notes in the margins.',
      'Draw the subject many times over a fashion-illustration sketchbook page'
    ),
    template: SKETCHBOOK_ADORATION_TEMPLATE,
  },
  {
    ...style(
      'chrome-stars',
      'Chrome stars',
      'A black-and-white close-up in a film frame, scattered with chrome Y2K stars.',
      'Place the subject into a black-and-white film frame surrounded by chrome stars'
    ),
    template: CHROME_STARS_TEMPLATE,
  },
  {
    ...style(
      'big-head',
      'Big head',
      'You as a big-head caricature, sprinting across the runway under a plane.',
      'Render the subject as a big-head caricature running across an airport runway'
    ),
    template: BIG_HEAD_TEMPLATE,
  },
  {
    // Two pictures, one template: the sunset shot is illustration.
    ...style(
      'skyline-perch',
      'Skyline perch',
      'You perched on top of a tower, drink in hand, with the whole city below.',
      'Place the subject sitting on top of a skyscraper antenna platform above the city'
    ),
    template: SKYLINE_PERCH_TEMPLATE,
  },
  {
    ...style(
      'grad-tungtung',
      'Grad & Tung Tung',
      'Graduation day, with a very tall wooden friend and his arm around you.',
      'Place the subject into a graduation photo beside a tall wooden character'
    ),
    template: GRAD_TUNGTUNG_TEMPLATE,
  },
  {
    ...style(
      'soft-film',
      'Soft film',
      'Two faded story frames: held hands in the mountains and dancing on a hill.',
      'Place the people into a soft film two-frame story collage'
    ),
    template: SOFT_FILM_TEMPLATE,
  },
  // ---- Character and text: the person changes, and so can the words.
  {
    ...style(
      'photo-stack',
      'Photo stack',
      'Two clipped photos of you on a green scrapbook wall, with cut-out letters you choose.',
      'Place the subject into a clipped two-photo scrapbook collage with cut-out letters'
    ),
    template: PHOTO_STACK_TEMPLATE,
  },
  {
    ...style(
      'retro-badge',
      'Enamel pin',
      'Your photo, and above it an enamel pin made of it, with a caption you choose.',
      'Turn the subject into an enamel pin above the photo it was made from'
    ),
    template: RETRO_BADGE_TEMPLATE,
  },
  {
    // Two pages that are two templates: swap yourself in and rewrite the
    // banner, or keep the second shot as it is and rewrite only its
    // banner. See `variants`.
    ...style(
      'rooftop-banner',
      'Banner drop',
      'You on top of the mast, with a banner that says whatever you want.',
      'Place the subject on a high-rise mast beside a black banner with custom text'
    ),
    template: ROOFTOP_BANNER_TEMPLATE,
    variants: [
      {
        ...style(
          'rooftop-banner-2',
          'Banner drop',
          'The shot exactly as it is — only the banner changes, to whatever you want it to say.',
          'Rewrite the words on the black banner hanging from the mast'
        ),
        template: ROOFTOP_BANNER_TEXT_TEMPLATE,
      },
    ],
  },
  {
    ...style(
      'trainer-card',
      'Trainer card',
      'You, and a holographic trainer card of you, with the card title you choose.',
      'Place the subject beside a holographic trainer card illustrated with them'
    ),
    template: TRAINER_CARD_TEMPLATE,
  },
  {
    ...style(
      'profile-breakout',
      'Profile breakout',
      'You tearing out of your own profile page, with your username and bio.',
      'Place the subject bursting through a social profile page with their username and bio'
    ),
    template: PROFILE_BREAKOUT_TEMPLATE,
  },
  {
    // A portrait treatment, and the only 'style'-role template in the
    // catalogue — the reference guides the look, it is not the picture
    // being edited. Last, so the scene templates lead the shelf.
    ...style(
      'fluted-glass',
      'Fluted glass',
      'Your portrait behind ribbed glass, with the soft streaks and grey backdrop of the reference.',
      'Place the subject behind fluted glass with soft, diffused light and a grey ribbed backdrop'
    ),
    template: FLUTED_GLASS_TEMPLATE,
  },
];

/** Where each bundled template lives: its own category, and the other
 *  categories it is also shown in (`tags`). */
const PLACEMENT: Record<string, { category: string; tags?: string[] }> = {
  'character-swap': { category: 'step-into' },
  'skyline-perch': { category: 'step-into', tags: ['street-lifestyle'] },
  'grad-tungtung': { category: 'step-into', tags: ['turn-into'] },
  'french-afternoon': { category: 'street-lifestyle', tags: ['step-into'] },
  'one-percent': { category: 'step-into', tags: ['d-social'] },
  'big-head': { category: 'turn-into', tags: ['illustration-art'] },
  'hamster-y2k': { category: 'turn-into', tags: ['d-social'] },
  'trainer-card': { category: 'turn-into', tags: ['d-social', 'illustration-art'] },
  'retro-badge': { category: 'turn-into', tags: ['d-social'] },
  'paper-doll': { category: 'illustration-art', tags: ['turn-into'] },
  'crayon-canyon': { category: 'illustration-art', tags: ['step-into'] },
  'sketchbook-adoration': { category: 'illustration-art' },
  'sketch-journal': { category: 'illustration-art', tags: ['d-social'] },
  'post-cull': { category: 'd-social', tags: ['d-photos'] },
  'marked-up': { category: 'd-social' },
  'my-space': { category: 'd-social', tags: ['illustration-art'] },
  'photo-stack': { category: 'd-photos', tags: ['d-social'] },
  'profile-breakout': { category: 'd-social', tags: ['step-into'] },
  'rooftop-banner': { category: 'd-social', tags: ['step-into'] },
  'soft-film': { category: 'd-photos' },
  'rainbow-portrait': { category: 'd-photos', tags: ['bold-surreal'] },
  'chrome-stars': { category: 'bold-surreal', tags: ['d-photos'] },
  'fluted-glass': { category: 'd-photos' },
};

/** The template categories, in Home's order (ids and names as in the live catalogue). */
const TEMPLATE_CATEGORIES: Omit<Category, 'styles'>[] = [
  { id: 'step-into', name: 'Step into a scene', layout: 'scroller' },
  { id: 'turn-into', name: 'Turn yourself into…', layout: 'scroller' },
  { id: 'illustration-art', name: 'Illustration & art', layout: 'scroller' },
  { id: 'street-lifestyle', name: 'Street & lifestyle', layout: 'scroller' },
  { id: 'bold-surreal', name: 'Bold & surreal', layout: 'scroller' },
  { id: 'd-social', name: 'Social media', layout: 'scroller' },
  { id: 'd-photos', name: 'Photo looks', layout: 'scroller' },
];

const TEMPLATE_SHELVES: Category[] = TEMPLATE_CATEGORIES.map((c) => ({
  ...c,
  styles: BUNDLED_TEMPLATES.filter((s) => PLACEMENT[s.id]?.category === c.id).map((s) => {
    const tags = PLACEMENT[s.id]?.tags;
    return tags ? { ...s, tags } : s;
  }),
}));

/** Older placeholder rows (still mostly placeholder art): findable by id,
 *  never listed on Home. */
const PLACEHOLDER_CATEGORIES: Category[] = [
  {
    id: 'trending',
    name: 'Trending',
    layout: 'wide',
    styles: [
      style('remove-crowd', 'Remove the crowd', 'Clears the people behind your subject and rebuilds what they were standing in front of.', 'Remove the background crowd and reconstruct the scene behind them'),
      style('studio-light', 'Studio light', 'Relights the face as if it were shot with a softbox, without flattening the scene.', 'Relight the subject with soft studio key lighting', true),
      style('golden-hour', 'Golden hour', 'Warm low-sun light, softened skin and a shallow background, applied to the photo you pick.', 'Apply warm golden-hour light with a shallow depth of field'),
      style('declutter', 'Declutter', 'Takes the stray objects out of the frame and leaves the room looking like that.', 'Remove clutter and stray objects from the scene'),
    ],
  },
  {
    id: 'portrait-edits',
    name: 'Portrait edits',
    layout: 'scroller',
    styles: [
      style('headshot', 'Headshot', 'A clean, evenly lit portrait on a neutral ground, cropped for a profile photo.', 'Convert to a professional headshot on a neutral background'),
      style('film-portrait', 'Film portrait', 'Muted colour, gentle grain and the falloff of a fast prime lens.', 'Apply a warm film portrait look with fine grain', true),
      style('black-and-white', 'Black and white', 'A contrasty monochrome conversion that keeps detail in skin and hair.', 'Convert to a high-contrast black and white portrait'),
      style('soft-skin', 'Soft skin', 'Evens skin tone without erasing texture — no plastic finish.', 'Even out skin tone while preserving natural texture'),
    ],
  },
  {
    id: 'restore',
    name: 'Restore old photos',
    layout: 'compare',
    styles: [
      style('colourise', 'Colourise', 'Adds believable colour to a black and white photograph.', 'Colourise this black and white photograph'),
      style('repair-damage', 'Repair damage', 'Fills in creases, tears and missing corners on a scanned print.', 'Repair scratches, creases and missing areas in this scan'),
      style('sharpen-faces', 'Sharpen faces', 'Recovers facial detail in a soft or low-resolution scan.', 'Restore facial detail and sharpness in this old photograph', true),
      style('remove-yellowing', 'Remove yellowing', 'Takes the age cast off a print and returns it to neutral.', 'Neutralise the yellow age cast in this print'),
    ],
  },
  {
    id: 'backgrounds',
    name: 'Backgrounds',
    // Was 'grid'. A two-up grid of every background ran roughly two screens
    // tall inline, which broke Home's rhythm of compact swipeable rows and
    // buried everything under it. The full set now lives on CategoryDetail's
    // tile wall, which is what "See all" is for. 'grid' stays a valid
    // CategoryLayout — a remote catalogue may still send one, and
    // HomeScreen still renders it.
    layout: 'scroller',
    styles: [
      style('plain-studio', 'Plain studio', 'Replaces whatever is behind the subject with an even studio backdrop.', 'Replace the background with a plain studio backdrop'),
      style('city-evening', 'City evening', 'Puts the subject on a lit street at dusk, matched to the light on them.', 'Place the subject on a city street at dusk with matching light', true),
      style('open-field', 'Open field', 'A wide outdoor background with the depth a long lens would give it.', 'Replace the background with an open field at a long focal length'),
      style('transparent', 'Cut out', 'Removes the background entirely and leaves the subject on its own.', 'Remove the background entirely, leaving only the subject'),
    ],
  },
];

/** What the app has with no catalogue: the template categories, plus the older
 *  placeholder rows. Those stay findable by id but Home does not list them
 *  (they are still mostly placeholder art); the catalogue's own categories are
 *  always listed. */
export const SEED_CATEGORIES: Category[] = [
  ...TEMPLATE_SHELVES,
  ...PLACEHOLDER_CATEGORIES.map((c) => ({ ...c, hiddenOnHome: true })),
];

/** One page of the style detail screen's pager, and the style it stands
 *  for — the style itself for its own reference and its examples, the
 *  variant for a variant's. */
export interface DetailPage {
  uri: string;
  style: Style;
}

/** `[hero, ...variants, ...examples]`. The style's own reference is always
 *  first, so a user who never swipes gets exactly what the card showed. */
export function detailPages(s: Style): DetailPage[] {
  const pages: DetailPage[] = [];
  if (s.heroUri) pages.push({ uri: s.heroUri, style: s });
  for (const v of s.variants ?? []) if (v.heroUri) pages.push({ uri: v.heroUri, style: v });
  for (const uri of s.exampleUris) pages.push({ uri, style: s });
  return pages;
}

/** Every style in the catalogue, flattened — used by the style detail route,
 *  which is handed an id rather than a category. */
export function findStyle(categories: Category[], styleId: string): Style | undefined {
  for (const category of categories) {
    for (const s of category.styles) {
      if (s.id === styleId) return s;
      const variant = s.variants?.find((v) => v.id === styleId);
      if (variant) return variant;
    }
  }
  return undefined;
}
