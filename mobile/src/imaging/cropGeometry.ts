// mobile/src/imaging/cropGeometry.ts
//
// The maths behind the interactive crop: a FIXED frame with the photo moving
// under it, which is the iOS Photos / Instagram model rather than the
// draggable-corner-handles one.
//
// That choice is the reason this can be smooth. Handles resize the frame
// mid-gesture, which reshapes the layout on every touch sample; a fixed frame
// never moves, so there is nothing to re-measure, nothing to hit-test at
// thumb precision, and the only things that change are two offsets and a
// scale — all of which live in SharedValues and never reach React at all
// while the finger is down.
//
// Pure, and split out from CropScreen.tsx for the reason every piece of
// geometry in this directory is: jest-expo's Skia mock has no loaded
// CanvasKit, so the screen itself cannot be mounted in a test and the maths
// would otherwise go uncovered. Three things in here are easy to get
// backwards and all three have tests:
//
//   - which axis a quarter turn swaps,
//   - which way a crop rect moves when the photo is mirrored,
//   - and the fact that BOTH have to be undone, in that order, because the
//     stored rect is in SOURCE coordinates while the user is aiming at a
//     photo that is already flipped and turned (renderers apply crop, then
//     flip, then rotate — "crop the print, then flip/turn it", as
//     PhotoStage.tsx puts it).
import type { NormalisedRect } from '../domain/types';

/** The same ceiling PhotoStage.tsx and BeforeAfterSlider.tsx use for their
 *  own pinch-zoom. Shared value, one number, so a photo does not zoom to a
 *  different limit depending on which screen you are on. */
export const MAX_CROP_ZOOM = 8;

export interface Size {
  width: number;
  height: number;
}

/** The crop frame: the largest box of the given aspect that fits the space
 *  available, centred in it. `aspect` is width/height; null means "the
 *  photo's own aspect", which is what the Original ratio offers — a frame
 *  you can still zoom into, which is the whole point of offering it. */
export function computeFrame(available: Size, aspect: number | null, sourceAspect: number): Size {
  const target = aspect ?? sourceAspect;
  if (!(target > 0) || available.width <= 0 || available.height <= 0) {
    return { width: 0, height: 0 };
  }
  let width = Math.min(available.width, available.height * target);
  let height = width / target;
  if (height > available.height) {
    height = available.height;
    width = height * target;
  }
  return { width, height };
}

/** The scale at which the photo exactly COVERS the frame — the minimum the
 *  gesture is allowed to reach. Cover, not contain: a crop frame showing
 *  letterbox bars would let the user "crop" empty stage, and the rect that
 *  came back would name pixels the photo does not have. */
export function coverScale(displayed: Size, frame: Size): number {
  'worklet';
  if (displayed.width <= 0 || displayed.height <= 0) return 1;
  return Math.max(frame.width / displayed.width, frame.height / displayed.height);
}

/** How far the photo may be dragged before the frame would leave it. Same
 *  shape as stageGeometry.ts's computeMaxPanOffset, and deliberately not that
 *  function: that one is about a zoomed VIEW inside its own box, where the
 *  content and the box start out the same size. Here the drawn photo starts
 *  out at least as big as the frame in one axis and usually bigger in the
 *  other, so the two bounds are independent. */
export function maxPan(drawn: Size, frame: Size): { x: number; y: number } {
  'worklet';
  return {
    x: Math.max(0, (drawn.width - frame.width) / 2),
    y: Math.max(0, (drawn.height - frame.height) / 2),
  };
}

export function clampPan(
  x: number,
  y: number,
  drawn: Size,
  frame: Size
): { x: number; y: number } {
  'worklet';
  const limit = maxPan(drawn, frame);
  return {
    x: Math.min(Math.max(x, -limit.x), limit.x),
    y: Math.min(Math.max(y, -limit.y), limit.y),
  };
}

export interface FrameToRectInput {
  /** The photo's size AS DISPLAYED — already quarter-turned, if it is. */
  displayed: Size;
  frame: Size;
  /** Total scale, including the cover scale. */
  drawnScale: number;
  translateX: number;
  translateY: number;
}

/** The frame's window onto the photo, as fractions of the DISPLAYED photo.
 *
 *  The photo is centred on the frame's centre and then moved by (tx, ty), so
 *  the frame's left edge sits `drawnW/2 - frameW/2 - tx` pixels in from the
 *  photo's left edge. Divide through by the drawn width and that is the
 *  fraction. Clamped because a gesture that ends exactly on the limit can
 *  land a hair outside it through floating-point, and a rect of 1.0000001
 *  width makes the exporter read past the edge of the image. */
export function frameToDisplayedRect({
  displayed,
  frame,
  drawnScale,
  translateX,
  translateY,
}: FrameToRectInput): NormalisedRect {
  const drawnWidth = displayed.width * drawnScale;
  const drawnHeight = displayed.height * drawnScale;
  if (drawnWidth <= 0 || drawnHeight <= 0) return { x: 0, y: 0, width: 1, height: 1 };

  const width = Math.min(frame.width / drawnWidth, 1);
  const height = Math.min(frame.height / drawnHeight, 1);
  const x = Math.min(Math.max(0.5 - (frame.width / 2 + translateX) / drawnWidth, 0), 1 - width);
  const y = Math.min(Math.max(0.5 - (frame.height / 2 + translateY) / drawnHeight, 0), 1 - height);
  return { x, y, width, height };
}

/** The gesture that produces a given window — the inverse of the above, and
 *  the reason re-opening crop shows you the crop you already had instead of
 *  resetting you to the middle of the photo. */
export function displayedRectToFrame(
  rect: NormalisedRect,
  displayed: Size,
  frame: Size
): { drawnScale: number; translateX: number; translateY: number } {
  if (rect.width <= 0 || rect.height <= 0 || displayed.width <= 0 || displayed.height <= 0) {
    return { drawnScale: coverScale(displayed, frame), translateX: 0, translateY: 0 };
  }
  // Both axes agree whenever the rect's aspect matches the frame's, which it
  // does for every rect this module produces. Taking the larger keeps the
  // frame covered if a stored rect from an earlier ratio does not.
  const drawnScale = Math.max(
    frame.width / (rect.width * displayed.width),
    frame.height / (rect.height * displayed.height)
  );
  const drawnWidth = displayed.width * drawnScale;
  const drawnHeight = displayed.height * drawnScale;
  return {
    drawnScale,
    translateX: (0.5 - rect.x) * drawnWidth - frame.width / 2,
    translateY: (0.5 - rect.y) * drawnHeight - frame.height / 2,
  };
}

/** Turn a rect the user aimed at on a flipped, turned photo into the rect
 *  that gets stored — which is in the SOURCE's own coordinates, before any
 *  of that happened.
 *
 *  Order matters and is the opposite of the render order. Renderers go crop
 *  -> flip -> rotate; undoing that means rotate first, then flip. Doing it
 *  the other way round is correct for 0° and 180° and silently wrong for the
 *  two quarter turns, which is exactly the kind of bug that ships. */
export function displayedRectToSource(
  rect: NormalisedRect,
  rotate: 0 | 90 | 180 | 270,
  flipH: boolean,
  flipV: boolean
): NormalisedRect {
  // Un-rotate. A clockwise turn of the photo sends the source point (u, v)
  // to the displayed point (1 - v, u) at 90°, so the inverse reads the
  // displayed rect's corners back through that map and re-derives the
  // min corner, which is why x and y are not simply swapped.
  let { x, y, width, height } = rect;
  if (rotate === 90) {
    ({ x, y, width, height } = { x: y, y: 1 - rect.x - rect.width, width: height, height: width });
  } else if (rotate === 180) {
    ({ x, y, width, height } = { x: 1 - rect.x - rect.width, y: 1 - rect.y - rect.height, width, height });
  } else if (rotate === 270) {
    ({ x, y, width, height } = { x: 1 - rect.y - rect.height, y: rect.x, width: height, height: width });
  }

  // Un-flip, in the source's own frame now that the turn is undone. A mirror
  // is its own inverse, so this is the same expression either direction.
  if (flipH) x = 1 - x - width;
  if (flipV) y = 1 - y - height;

  return { x, y, width, height };
}

/** The other direction, for seeding the gesture from a stored rect. */
export function sourceRectToDisplayed(
  rect: NormalisedRect,
  rotate: 0 | 90 | 180 | 270,
  flipH: boolean,
  flipV: boolean
): NormalisedRect {
  let { x, y, width, height } = rect;
  if (flipH) x = 1 - x - width;
  if (flipV) y = 1 - y - height;

  if (rotate === 90) {
    return { x: 1 - y - height, y: x, width: height, height: width };
  }
  if (rotate === 180) {
    return { x: 1 - x - width, y: 1 - y - height, width, height };
  }
  if (rotate === 270) {
    return { x: y, y: 1 - x - width, width: height, height: width };
  }
  return { x, y, width, height };
}

/** A rect that selects the whole photo is not a crop — it is the absence of
 *  one, and storing it as a rect would leave `hasEdits` and the Reset button
 *  claiming the photo is cropped when it is not. The tolerance absorbs the
 *  rounding in a gesture that was dragged back to the edges by hand. */
export function isFullFrame(rect: NormalisedRect, tolerance = 0.002): boolean {
  return (
    Math.abs(rect.x) <= tolerance &&
    Math.abs(rect.y) <= tolerance &&
    Math.abs(1 - rect.width) <= tolerance &&
    Math.abs(1 - rect.height) <= tolerance
  );
}

/** Where the photo has to sit, after a zoom, for the point that was under
 *  the fingers to still be under them.
 *
 *  The photo's centre is at the stage centre plus the pan offset `t`, so a
 *  point sitting at screen offset `f` from the stage centre is at photo
 *  offset `(f - t) / s`. Holding that constant while the scale goes from `s`
 *  to `s'` gives `t' = f - (f - t) · (s'/s)`.
 *
 *  Zooming about the stage's centre instead — i.e. leaving `t` alone — is
 *  what a first cut does, and it is wrong in a way that is hard to name when
 *  you see it: the picture slides out from under the fingers pinching it,
 *  faster the further from the centre they are, and reads as the photo
 *  jumping somewhere else rather than as a zoom. */
export function pinchAnchoredPan(
  focalFromCentreX: number,
  focalFromCentreY: number,
  panX: number,
  panY: number,
  scaleRatio: number
): { x: number; y: number } {
  'worklet';
  return {
    x: focalFromCentreX - (focalFromCentreX - panX) * scaleRatio,
    y: focalFromCentreY - (focalFromCentreY - panY) * scaleRatio,
  };
}
