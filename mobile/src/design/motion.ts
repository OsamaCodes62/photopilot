// mobile/src/design/motion.ts
import { Easing } from 'react-native-reanimated';

/** Two curves. Everything else in the prototype is plain `ease`. */
export const curve = {
  emphasized: Easing.bezier(0.22, 1, 0.36, 1), // sheets, morphs, pops
  sweep: Easing.bezier(0.45, 0, 0.55, 1), // processing light sweep only
  ease: Easing.inOut(Easing.quad), // CSS `ease` approximation
  /** The photo stage's own resize (imaging/PhotoStage.tsx). NOT `emphasized`
   *  — that curve's first control point is already at y=1 (0.22, 1), so it
   *  covers ~58% of the travel in the first 50ms and ~85% in the first
   *  100ms. On a sheet or a chip pop, where the thing being moved is small
   *  and the motion is meant to feel snappy, that is the point. On the
   *  photo it read as a snap that finished long before the keyboard it is
   *  supposed to move WITH had stopped sliding — the design_handoff README
   *  and Step 19 both ask for "one coordinated motion", and matching the
   *  keyboard means actually spending the 320ms. A standard decelerate does
   *  that: quick off the mark, settling over the full duration. */
  photoResize: Easing.out(Easing.cubic),
  /** The photo stage's quarter turn (imaging/PhotoStage.tsx).
   *
   *  In-out, and deliberately NOT `emphasized`. That curve is at roughly
   *  half its travel by a tenth of its duration, which is right for a sheet
   *  arriving but wrong for a rotation: the photo appeared to whip most of
   *  the way round and then crawl, which reads as a snap followed by a
   *  settle rather than as a turn. A quarter turn is a physical movement
   *  and wants to accelerate and decelerate. */
  photoTurn: Easing.bezier(0.4, 0, 0.2, 1),
} as const;

export const duration = {
  press: 120,
  fade: 200, // opacity swap, scrim, border/bg; also the hold threshold
  ring: 220,
  screenPicker: 220,
  maskOpacity: 250,
  screenDefault: 260, // editor, projects, profile
  screenHome: 280,
  chipMorph: 300, // transform half of the chip-row cross-fade
  toastRise: 300,
  menuSheet: 300,
  screenSlow: 300, // processing, result, error
  // One coordinated motion, not two: the design_handoff README states the
  // prompt field's 48->86 grow and the photo's 100%->68% shrink as a single
  // "320ms cubic-bezier(.22,1,.36,1)" transition, and plan/05-milestone-1.md
  // Steps 10 and 19 both say the same (Step 19: "one coordinated 320ms
  // motion"). plan/03-design-system.md's separate `inputGrow: 300` / `ease`
  // reading of the raw prototype CSS is the outlier here — dropped rather
  // than kept as a second, conflicting token. See ADR-003 row 23.
  photoShrink: 320, // 100% -> 68%; also the prompt field's 48 -> 86 grow
  /** A crop committing on the photo stage (imaging/PhotoStage.tsx).
   *
   *  A crop changes the box's ASPECT, and an aspect is layout — it cannot be
   *  eased, it arrives in the frame React commits it in. Left at that, the
   *  photo simply cut from one shape and size to another in a single frame
   *  with nothing in between, which read as a jerk rather than as an edit
   *  landing — worst going to a landscape preset, where the shape changes
   *  most. So the size settles in behind the shape instead.
   *
   *  Slower than `photoShrink` on purpose, and for the same reason
   *  `photoTurn` is: a shrink is the photo getting out of the way of the
   *  keyboard and should not draw the eye, whereas a crop IS the edit, and
   *  is the only feedback that the preset did anything. */
  cropSettle: 360,
  /** One quarter turn of the photo stage. Slower than `photoShrink` on
   *  purpose: a resize is the photo getting out of the way of something
   *  else and should not draw the eye, whereas a turn IS the edit — it is
   *  the only feedback that the button did anything, and at 320ms it was
   *  over before it registered as a turn at all. */
  photoTurn: 380,
  sheet: 340, // translateY(101%) -> 0; also stage padding
  stageLabel: 400,
  resultPop: 420,
  breathe: 1500,
  sweep: 2200,
  toastDwell: 2200,
  placeholderRotate: 3800,
} as const;

export const delay = { chipIn: 40 } as const;

export const press = {
  homeCta: 0.978,
  primary: 0.982, // Generate, Save, Refine
  chip: 0.96,
  slot: 0.99, // Template upload's add-photo slot
} as const;
