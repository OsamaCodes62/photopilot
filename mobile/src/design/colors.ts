// mobile/src/design/colors.ts
// Values read from design_handoff_photopilot/design/PhotoPilot.dc.html.
// The prototype uses 21 distinct bone alphas and 19 white alphas; naming each one
// would be a worse system than a helper. Named tokens carry semantic roles;
// the helpers cover the long tail.

const INK = '26,24,21';
const BONE = '247,244,239';
const WHITE = '255,255,255';
const EMBER = '194,90,46';

export const ink = (a: number) => `rgba(${INK},${a})`;
export const bone = (a: number) => `rgba(${BONE},${a})`;
export const white = (a: number) => `rgba(${WHITE},${a})`;
export const emberA = (a: number) => `rgba(${EMBER},${a})`;

export const colors = {
  // --- Light ground ("paper"): Home, Projects, Profile ---
  paper: '#F5F2ED',
  ink: '#1A1815',
  inkSecondary: ink(0.56), // Home sub-copy
  inkTertiary: ink(0.42), // mono labels, inactive tab
  inkMuted: ink(0.5), // wordmark
  inkHairline: ink(0.1), // list separators
  inkBorder: ink(0.12), // credit-pill border
  inkBorder15: ink(0.15), // empty-state card border
  inkStripe: ink(0.055), // empty-state repeating stripe
  tileLight: '#E4DFD7', // grid placeholder tile
  avatarBg: '#E0DAD1',

  // --- Dark grounds ---
  stage: '#100F0E', // editor, result, error
  stageAlt: '#0E0D0C', // processing
  stagePicker: '#141312',
  stagePaywall: '#141210',
  photoBox: '#0B0A0A', // behind the photo inside the stage card
  pickerTile: '#1C1B19',
  /** Solid 44pt nav buttons on `stage` — Template upload's back button
   *  (Design/design_handoff_template_upload_flow). */
  buttonDark: '#1C1B1A',

  // --- Text on dark ---
  bone: '#F7F4EF',
  boneSecondary: bone(0.55),
  bonePlaceholder: bone(0.34),
  boneDisabled: bone(0.4),
  boneDim: bone(0.3), // Reset when nothing changed
  boneZero: bone(0.35), // adjust value at 0; Done before painting

  // --- Glass surfaces (each pairs with a blur intensity in elevation.ts) ---
  sheet: 'rgba(26,24,23,.94)', // adjust, advanced, history
  sheetStrong: 'rgba(26,24,23,.95)', // refine, export
  sheetAlt: 'rgba(28,26,25,.92)', // import action sheet
  sheetAlt93: 'rgba(28,26,25,.93)', // ... overflow menu
  tray: 'rgba(24,22,21,.92)', // editor prompt tray
  /** What `tray` actually COMPOSITES to over `stage` — 24,22,21 at .92 over
   *  16,15,14. Needed wherever something has to fade INTO the tray rather
   *  than sit on it — the tray's own chip strip used this before it was
   *  removed, and any future fade into the tray needs it: a gradient
   *  ending at the translucent `tray` value tops out at 92% and leaves the
   *  thing it is meant to hide faintly showing through, and one ending at
   *  `stage` is a few shades too dark and reads as a patch. Recompute this
   *  if either of those two changes. */
  trayOpaque: '#171514',
  tabBar: 'rgba(245,242,237,.72)',
  toastBg: 'rgba(20,18,17,.9)',
  chipGlass: 'rgba(16,15,14,.55)', // VERSION n OF m chip
  projectBadge: 'rgba(16,15,14,.5)',
  railTag: 'rgba(10,9,9,.6)',
  paywallClose: 'rgba(20,18,16,.5)',
  scrim: 'rgba(8,7,7,.5)',

  // --- Fills and borders on dark ---
  fieldFill: white(0.045), // prompt field background
  fillDark: white(0.06), // export segmented tray
  fillDark08: white(0.08), // Generate, disabled
  hairlineDark: white(0.13),
  /** The dashed outline of an empty photo slot / add-reference tile. */
  dashedDark: bone(0.22),
  /** Hairline around an attached reference thumbnail. */
  thumbBorder: white(0.18),
  trackDark: white(0.14), // slider track; also unselected version ring
  zeroTick: white(0.3), // slider zero tick
  cmpDivider: white(0.9),
  cmpKnob: white(0.95),

  // --- The single accent ---
  ember: '#C25A2E',
  /** `ember` darkened, for ember-coloured TEXT sitting on `emberPlan`
   *  (emberA(0.1) over `paper`). Added for the Home earn-credits strip:
   *  Design/design_handoff_home_rn §Accessibility is explicit that "plain
   *  `colors.ember` on that tint does not pass" 4.5:1, and names this value.
   *  Use it only for that pairing — on `paper` itself, `ember` passes. */
  emberDark: '#A8471F',
  emberInk: '#FFF7F2', // label on ember
  emberFill: emberA(0.85), // slider fill
  emberMask: emberA(0.62), // mask paint
  emberChip: emberA(0.9), // AREA SELECTED chip
  emberBrush: emberA(0.18), // selected brush pill fill
  emberEntry: emberA(0.16), // "Area selected" chip fill
  emberFocus: emberA(0.13), // editor focus glow
  emberPlan: emberA(0.1), // selected plan card fill
  emberProfile: emberA(0.06), // profile plan card
  emberBorder: emberA(0.55), // focused field border

  danger: '#B23B2A', // "Delete account", and the error toast's glyph
} as const;

/** Shared gradient stops, kept apart from the flat `colors` map above
 *  because a gradient is a list, not a single value. Not derived from the
 *  design handoff (nothing in it uses a gradient fill) — added for the
 *  startup sign-in bonus pitch (design/components/SignInBonusModal.tsx) and
 *  named for the ROLE ("reward"), not that one screen, so a later reward-
 *  style surface (a streak card, a referral bonus) reuses this instead of a
 *  new one-off inline gradient.
 *
 *  Built from the app's own two dark tones — `ember` (the single accent)
 *  and `stagePaywall` (the paywall's near-black ground) — rather than an
 *  unrelated hue: an early version borrowed a pink/violet gradient from a
 *  competitor's screenshot, which read as off-brand next to every other
 *  ember-and-dark surface in the app.
 *
 *  UPDATED 2026-09-22: this note used to end "the CTA itself stays a plain
 *  PrimaryButton (solid ember) rather than a second gradient". The paywall's
 *  CTA is gradient-filled now, by product decision. The rule that actually
 *  mattered survives and is stated on `ember` below: one accent, never a
 *  second hue. `PrimaryButton` is still solid by default and every other
 *  primary action in the app still is — only the paywall opts in. */
export const gradients = {
  /** The pitch card: ember fading diagonally into the paywall's dark ground. */
  reward: ['#C25A2E', '#141210'] as const,
  /** The paywall's primary action and its BEST VALUE / MOST CHOSEN badge. A
   *  sweep across the ONE ember accent — a lighter and a deeper shade of it
   *  — never a second hue. The palette has a single accent on purpose
   *  (03 §2), and a gradient that introduces a new colour would quietly
   *  break that. */
  ember: ['#D4703E', '#C25A2E', '#AE4A20'] as const,
  /** A barely-there warm wash behind the selected plan row, so selection
   *  reads at a glance without competing with the CTA. */
  emberSelected: ['rgba(194,90,46,0.18)', 'rgba(194,90,46,0.07)'] as const,
} as const;

/** The paywall redesign's own palette, from
 *  `Design/design_handoff_paywall_rn/README.md` ("Design Tokens").
 *
 *  Scoped rather than merged into `colors` above, and deliberately NOT
 *  reconciled with it: that handoff is high-fidelity with final-intent
 *  values, and its greys are a shade cooler and its accent a shade deeper
 *  than the app's originals (#C95A22 vs `ember` #C25A2E, #0B0B0C vs
 *  `stagePaywall` #141210). Folding these into the shared tokens would
 *  silently restyle every other dark surface in the app; leaving them here
 *  means the paywall matches its handoff and nothing else moves.
 *
 *  If the rest of the app is ever restyled to this palette, delete this
 *  group and update `colors` — do not let the two drift independently. */
export const paywall = {
  bg: '#0B0B0C',
  clipFill: '#111113',
  rowFill: '#141518',
  surface: '#17181A',
  border: '#2A2A2C',
  borderMuted: '#4A4744',
  textPrimary: '#F2F0EE',
  textPlan: '#E2DFDA',
  textLink: '#CFCCC7',
  textSubtitle: '#A8A49F',
  textMeta: '#8A8680',
  textLegal: '#77736E',
  closeGlyph: '#E6E3DF',
  accentFill: '#C95A22',
  accentBorder: '#D9622C',
  accentLight: '#E5873F',
  accentTint: 'rgba(201,90,34,0.12)',
  /** Dark, nearly opaque, warmed by the accent: the pill sits on the moving
   *  promo video, where the handoff's 16% orange tint disappeared. */
  quotaFill: 'rgba(24,15,10,0.85)',
  quotaBorder: 'rgba(217,98,44,0.85)',
} as const;

/** Paywall gradients, same source. */
export const paywallGradients = {
  /** Continue button, vertical. */
  cta: ['#D9682E', '#BF4F1C'] as const,
  /** The promo clip's bottom fade. MUST end at solid `paywall.bg` so the
   *  headline reads at full contrast — the handoff is explicit that the
   *  video must not simply be dimmed with opacity. */
  clipFade: ['rgba(11,11,12,0)', 'rgba(11,11,12,0.6)', '#0B0B0C'] as const,
} as const;


/** Hatch fills for the style-gallery image placeholders
 *  (design/components/PlaceholderImage.tsx). Every image slot in
 *  `Design/design_handoff_home_rn` is a hatched rectangle, and no real style
 *  art exists yet — these are the stripe pairs that hatch is drawn from,
 *  taken from the handoff's own `repeating-linear-gradient` stops.
 *
 *  They are a PLACEHOLDER TREATMENT, not a loading state: once a style has
 *  real imagery, the loading state is the flat `tileLight` / `photoBox` fill
 *  the handoff's "Assets still needed" section specifies, never this hatch.
 *  Delete this group when the last placeholder slot is filled. */
export const hatch = {
  /** "before" half, and any plain style card, on the light ground. */
  before: ['#E4DFD7', '#DCD6CC'] as const,
  /** "after" half — a shade warmer, so a split card reads as two images. */
  after: ['#EFE7DA', '#E7DECE'] as const,
  /** The style-detail hero, on `stage`. */
  dark: ['#1C1A18', '#161413'] as const,
  /** One stripe cycle, in points. */
  period: 18,
} as const;
