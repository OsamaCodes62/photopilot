// mobile/src/design/layout.ts

/** Gutters are per-surface, not per-theme. The 14px editor header is deliberate:
 *  it lets the 44x44 glass circles sit closer to the bezel than the content does. */
export const gutter = {
  paper: 22, // Home, Projects, Profile
  header: 14, // editor + result headers
  stage: 10, // photo stage horizontal padding (vertical 14)
  footer: 20, // result footer
  picker: 18,
  sheetBody: 20, // adjust / history / export bodies
  sheetList: 12, // sheet action lists
  refine: 18,
  tray: 18, // prompt tray (vertical 16)
  paywall: 24,
  processing: 32, // also error
  floating: 10, // import + menu sheets, inset from screen edge
} as const;

export const inset = {
  paperTop: 56,
  pickerTop: 56,
  stageTop: 54, // editor + result
  paywallTop: 50, // close button
  scrollBottom: 110, // clearance under the floating tab bar
} as const;

/** Every vertical gap that appears in the prototype. Use these, not arbitrary numbers. */
export const space = [
  2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 26, 28, 30, 34, 36, 40, 46,
  70, 80, 110,
] as const;

export const radii = {
  xs: 6,
  sm: 8,
  badge: 9,
  tile: 10,
  thumb: 11,
  card: 12,
  historyRow: 13,
  project: 14,
  input: 15,
  button: 16,
  profileCard: 18,
  sheetFloat: 22,
  tabBar: 22,
  sheetTop: 24,
  pill: 999,
} as const;

/** Minimum 44 everywhere. See plan/03-design-system.md §6 for how to hit it in RN —
 *  the design's CSS negative-margin trick has no direct RN equivalent (no line-box
 *  collapse); use minHeight + centred flex on the container instead. */
export const touch = {
  min: 44,
  circle: 44, // header back / overflow / projects +
  chip: 44,
  brushPill: { w: 48, h: 44 },
  listRow: 48,
  sheetRow: [54, 56, 58, 60],
  primaryButton: { editor: 54, paywall: 56, home: 58, export: 58, empty: 52 },
  sliderRow: 52, // 3px visual track, 28px knob
  tabItem: 50,
  tabBar: 62,
  qualitySegment: 42, // the one sub-44 element; flagged, not fixed, in the design doc
} as const;

export const grid = {
  homeRecent: { cols: 3, gap: 7, radius: radii.thumb },
  picker: { cols: 3, gap: 2, radius: 0 },
  projects: { cols: 2, colGap: 12, rowGap: 18, aspect: 3 / 4, radius: radii.project },
  /** CategoryDetail's "See all" tile wall: three-up, SQUARE (aspect 1), with
   *  the caption below. Deliberately not `projects` — that is a 2-up list of
   *  tall 3:4 cards, which is a reading shape; this is a browsing shape. */
  styleTiles: { cols: 3, colGap: 10, rowGap: 16, aspect: 1 },
} as const;

/** The editor's prompt tray (EditorScreen.tsx's `styles.tray` + the two rows
 *  inside it). Every one of these numbers is consumed TWICE — once by the
 *  tray's own styles, once by imaging/stageLayout.ts, which has to subtract
 *  the tray's height from the photo's budget because the tray is a real,
 *  in-flow sibling below the stage. They live here, not as literals at
 *  either site, so the two can never drift apart: a tray that grows a row
 *  without stageLayout knowing puts the photo behind it. */
export const tray = {
  padH: gutter.tray, // 18
  padV: 16,
  gap: 10, // between the tool row and the field row
  toolRow: touch.chip, // 44 — the quality/Done row above the prompt field
  // design/components/PromptInput.tsx's COLLAPSED_HEIGHT / EXPANDED_HEIGHT.
  promptCollapsed: 48,
  promptExpanded: 86,
} as const;

/** The tray's height with the prompt field at rest, excluding the bottom
 *  safe-area inset (the tray adds that separately, on top of its own
 *  `padV`). 16 + 44 + 10 + 48 + 16 = 134. */
export const TRAY_BASE_HEIGHT =
  tray.padV * 2 + tray.toolRow + tray.gap + tray.promptCollapsed;

/** Photo stage geometry. See ADR-003 §C3: source aspect clamped to [3/4, 3/2], contain —
 *  the design's own fixed 2:3 + object-fit:cover contradicts its own 3:4 export sizes. */
export const stage = {
  // ADR-003 C3 left this open ("needs design sign-off"); these are the
  // signed-off numbers. [3/4, 3/2] was too narrow to be a guard against
  // EXTREMES, which is the only thing an aspect clamp is for — it caught
  // 2:3, the single most common aspect a phone camera produces, and
  // letterboxed it with ~20px of dead `photoBox` down each side of every
  // portrait photo in the app. [9/16, 16/9] passes every ordinary photo
  // aspect through untouched (2:3, 3:4, 1:1, 4:3, 3:2, 16:9) and still
  // clamps the things the rule exists for: panoramas, screenshot strips,
  // extreme crops. On a 402pt-wide screen that alone gives a 2:3 photo a
  // 537px-tall box instead of a 477px one with bars — 27% more photo, and
  // no bars.
  aspectClampMin: 9 / 16,
  aspectClampMax: 16 / 9,
  radius: radii.button,
  padH: gutter.stage, // 10 — see gutter.stage
  padV: 14, // bottom breathing gap, between the photo and the tray/sheet
  padTop: 6, // top breathing gap, between the photo and the header row above it —
  // deliberately smaller than padV: the photo is meant to reach up close behind
  // the floating header (see stageLayout.ts's topInset), not leave a full gap.
  padBottomDefault: 4, // no sheet open — the tray sits right under it
  padBottomAdjust: 336,
  padBottomAdvanced: 320,
  // The field's own 48->86 growth (design/components/PromptInput.tsx's
  // EXPANDED_HEIGHT - COLLAPSED_HEIGHT) — reserved the instant focus fires,
  // a beat before the keyboard's own height arrives, so the photo doesn't
  // visibly jump twice (once for focus, again once the keyboard lands).
  // Derived, not a literal 38: it IS that pair of heights, and a change to
  // either has to reach stageLayout.ts's bottom-chrome sum.
  promptGrow: tray.promptExpanded - tray.promptCollapsed,
  // The "comfortable" photo height stageLayout.ts's `scrimAmount` measures
  // against — NOT a hard floor: the photo still shrinks to whatever the
  // keyboard honestly leaves (inflating it further would push it past
  // PhotoStage's own frame, which — centered, no overflow clip — spills
  // that excess up behind the header as readily as down behind the tray).
  // Below this height EditorScreen dims the photo with a black scrim
  // instead of fighting for a few more pixels: on a small device there
  // just isn't room for a comfortably-sized photo AND the tray AND the
  // keyboard at once, and receding visually is the honest way to give the
  // field the space it needs. Supersedes plan/05-milestone-1.md's flat 68%
  // shrink: that number stacked ON TOP OF the keyboard-height subtraction
  // rather than replacing it, so the photo shrank far more than the
  // keyboard actually required — product feedback once seen running was
  // that it read as "too small," not "coordinated."
  minPhotoHeight: 160,
} as const;

export const versionRail = { w: 44, h: 58, radius: radii.badge } as const;
export const historyThumb = { w: 44, h: 56, radius: radii.historyRow } as const;

/** The floating tab pill (app/TabBar.tsx) and the room a tab screen has to
 *  leave below its content for it.
 *
 *  `gap` is measured from the top of the system's bottom inset, not from the
 *  bottom of the window — on Android the pill sat directly on top of
 *  back/home/recents because it was a flat 16 from the window edge, and on
 *  iOS it crowded the home indicator. Every consumer adds the inset. */
export const tabBar = {
  /** Between the system's bottom inset and the pill. */
  gap: 16,
  /** Between the last row of scrolling content and the pill, so content can
   *  be scrolled clear of it rather than ending underneath. */
  breathing: 32,
} as const;

/** What a scrolling tab screen must reserve at the end of its content.
 *  Pure, so it can be asserted without a renderer; the caller supplies
 *  `safeAreaBottom` from useSafeAreaInsets. */
export function tabBarClearance(safeAreaBottom: number): number {
  return tabBar.gap + touch.tabBar + tabBar.breathing + safeAreaBottom;
}

/** The strip between the bottom of the floating pill and the bottom of the
 *  window — `tabBar.gap` plus the system inset, the exact offset TabBar.tsx
 *  positions itself with.
 *
 *  A tab screen that clips its scroll view this far from the window bottom
 *  gets content passing UNDER the pill (which is glass, and is meant to be
 *  seen through) while nothing renders in the bare strip BELOW it. Without
 *  it, a tall row scrolls past the pill and keeps drawing in that strip with
 *  nothing over it, which reads as a rendering bug rather than as depth. */
export function tabBarBottomEdge(safeAreaBottom: number): number {
  return touch.tabBar + tabBar.gap + safeAreaBottom;
}

/** What that same screen then reserves INSIDE the clipped scroll view. The
 *  pill's own height plus breathing room — `tabBar.gap` and the inset are
 *  already outside the scroll frame, so counting them again would strand the
 *  last row well above the pill. */
export function tabBarClippedClearance(): number {
  return tabBar.breathing;
}
