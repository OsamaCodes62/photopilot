// mobile/src/imaging/geometryTransition.ts
//
// The maths for turning the photo stage in place.
//
// What it replaced: nothing animated the ANGLE at all. `rotate` went into
// Skia's Group transform as a plain number, so the photo cut from one
// orientation to the next in a single frame. What moved on screen was
// PhotoStage's `sizeMorph`/`offsetMorph` — a scale and a vertical offset
// built for keyboard and sheet resizes — which animate over 320ms from
// whatever they were holding. A rotation changes the box's LAYOUT
// dimensions instantly, so those two started from values computed for the
// old box: the photo appeared already-rotated, at the wrong size, high up
// the frame, and then grew and slid into place. Read frame by frame off a
// screen recording, that is one jump cut followed by a 320ms slide — which
// is exactly the "it moves first, then rotates" it was reported as.
//
// Turning in place instead means holding the layout box at the orientation
// currently DRAWN, animating a rotation plus a uniform scale on top of it,
// and committing the new layout only once the turn has finished. These two
// functions are that transform; PhotoStage.tsx owns the state machine.
export type Quarter = 0 | 90 | 180 | 270;

export interface BoxSize {
  width: number;
  height: number;
}

/** The SHORT way round, in degrees, from one quarter-turn to another:
 *  0 -> 270 is -90, not +270. Rotate-left must look like a left turn. */
export function rotationDelta(from: Quarter, to: Quarter): number {
  const forward = (((to - from) % 360) + 360) % 360;
  return forward > 180 ? forward - 360 : forward;
}

/** The uniform scale that lands the LAID-OUT box — always the unrotated
 *  photo, see PhotoStage.tsx — on the box the photo is presented at once it
 *  has been turned by `quarter`.
 *
 *  Exact, not an approximation, and for the same reason `turnScale` below is:
 *  a quarter turn swaps the aspect, and `computeStageBox` gives the largest
 *  rect of a given aspect inside the same bounds either way, so `display` is
 *  always `base` transposed and scaled. One number maps one onto the other
 *  with no stretch. A half turn changes no dimension at all, so it is the
 *  ratio of the widths, which is 1. */
export function quarterFitScale(base: BoxSize, display: BoxSize, quarter: Quarter): number {
  const swapped = quarter === 90 || quarter === 270;
  const presentedWidth = swapped ? base.height : base.width;
  if (presentedWidth <= 0) return 1;
  return display.width / presentedWidth;
}

/** The uniform scale that lands a box of `from` dimensions, once turned by
 *  `delta`, exactly on a box of `to` dimensions.
 *
 *  Uniform is not an approximation, it is exact. A quarter turn swaps the
 *  source aspect, so `to` always has `from`'s aspect inverted — which is
 *  the aspect `from` presents once it has been turned. One number therefore
 *  maps the turned box onto the target with no stretch, which is what lets
 *  the photo keep its proportions through the whole turn. A half turn
 *  changes no dimension at all, so it is 1.
 *
 *  BOTH BOXES MUST BE VISIBLE SIZES, not layout sizes. The stage draws its
 *  box at `layout x sizeMorph`, and with the Adjust sheet open that morph is
 *  below 1 for a tall box and exactly 1 for a short one — a portrait box is
 *  clamped by the reduced height, a landscape box is not. Feeding this the
 *  layout boxes made the turn end at the right layout size and the wrong
 *  morph, so the photo turned smoothly and then snapped bigger at the
 *  instant the new layout committed. See PhotoStage.tsx's `visibleSize`. */
export function turnScale(from: BoxSize, to: BoxSize, delta: number): number {
  const quarter = Math.abs(delta) === 90;
  const presentedWidth = quarter ? from.height : from.width;
  if (presentedWidth <= 0) return 1;
  return to.width / presentedWidth;
}

/** Undoes the swap EditorScreen.tsx applies before handing the stage its
 *  source dimensions, so the box can be recomputed for an orientation that
 *  is not the one the props describe — the orientation still on screen
 *  while a turn plays out. */
export function unrotatedSource(width: number, height: number, rotate: Quarter): BoxSize {
  const swapped = rotate === 90 || rotate === 270;
  return swapped ? { width: height, height: width } : { width, height };
}

/** Applies that swap again, for whichever orientation is being drawn. */
export function rotatedSource(base: BoxSize, rotate: Quarter): BoxSize {
  const swapped = rotate === 90 || rotate === 270;
  return swapped ? { width: base.height, height: base.width } : base;
}

/** A box as it is actually drawn: its layout size times the morph the stage
 *  is currently applying to it. */
export function visibleSize(box: BoxSize, morph: number): BoxSize {
  return { width: box.width * morph, height: box.height * morph };
}

/** The morph PhotoStage applies to a box so it fits the height currently
 *  available — the stage's own `targetScale`, factored out so the turn can
 *  ask what the morph WILL be for a box it has not laid out yet. */
export function fitMorph(box: BoxSize, availableBox: BoxSize): number {
  if (box.height <= 0) return 1;
  return Math.min(1, availableBox.height / box.height);
}
