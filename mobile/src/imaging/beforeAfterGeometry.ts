// mobile/src/imaging/beforeAfterGeometry.ts
//
// Pure gesture-decision math for BeforeAfterSlider, pulled out so it is
// unit-testable without a Skia runtime — jest-expo's Skia mock has no
// loaded CanvasKit WASM, so even Skia.XYWHRect is undefined in this
// project's Jest setup, and the full component can't mount there. This is
// also where the axis convention the plan calls out as "the easiest thing
// here to get backwards, with no test to catch it" gets one.
//
// `cmp` is the LEFT EDGE OF THE AFTER PANE, as a % of the photo's ON-SCREEN
// width: 0 is fully after, 100 is fully before. The bar runs top to bottom
// and travels left and right, and — this is the part that moved — it does
// both in the STAGE's coordinates, never the photo's. Rotating the photo
// turns the picture underneath it and leaves the bar exactly where it was.
import type { NormalisedRect } from '../domain/types';

export const NEAR_THRESHOLD = 9; // % of width — grabbing this close to the divider tracks immediately
export const DRAG_COMMIT_THRESHOLD = 4; // % of width — otherwise it "catches up" only past this

export function clampPct(value: number): number {
  'worklet';
  return Math.min(Math.max(value, 0), 100);
}

/** Peek overrides the EFFECTIVE value to `maxValue` (full before/original —
 *  100 when the image fills the canvas, or visiblePctRange's own `max` when
 *  it doesn't) without touching `cmp` itself, so releasing the peek
 *  restores exactly where the drag left off. `maxValue` defaults to the
 *  unclamped 100 so callers that never pass it (and existing tests) keep
 *  today's behaviour. */
export function effectiveCompare(peek: boolean, cmpValue: number, maxValue: number = 100): number {
  'worklet';
  return peek ? maxValue : cmpValue;
}

export function isNearDivider(pct: number, cmpValue: number): boolean {
  'worklet';
  return Math.abs(pct - cmpValue) < NEAR_THRESHOLD;
}

/** Grabbing within NEAR_THRESHOLD of the divider tracks immediately;
 *  grabbing further away only "catches up" once the finger has moved more
 *  than DRAG_COMMIT_THRESHOLD from where the gesture began. */
export function shouldCommitDrag(near: boolean, pct: number, startPct: number): boolean {
  'worklet';
  return near || Math.abs(pct - startPct) > DRAG_COMMIT_THRESHOLD;
}

/** A tap snaps fully to whichever side the divider is currently mostly on. */
export function tapSnapTarget(cmpValue: number): number {
  'worklet';
  return cmpValue > 50 ? 0 : 100;
}

export function clampToRange(value: number, min: number, max: number): number {
  'worklet';
  return Math.min(Math.max(value, min), max);
}

/** The on-screen box a card of `width` x `height` occupies once it has been
 *  turned by `angle` (radians) and scaled by `scale` — its axis-aligned
 *  bounding box.
 *
 *  This is what the divider, its knob and the two corner tags are positioned
 *  against, and the reason they can be positioned at all: they live OUTSIDE
 *  the photo's rotation, in the stage's own screen coordinates, so they need
 *  the photo's screen rectangle rather than its layout one. At rest the turn
 *  is a whole number of quarters and this IS the photo; mid-turn it is the
 *  bounding box of a tilted card, which is what the split band wants too. */
export function presentedExtent(
  width: number,
  height: number,
  angle: number,
  scale: number
): { width: number; height: number } {
  'worklet';
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { width: (width * cos + height * sin) * scale, height: (width * sin + height * cos) * scale };
}

export interface VisiblePctRangeInput {
  width: number;
  height: number;
  rotate: 0 | 90 | 180 | 270;
  crop: NormalisedRect | null;
  imageWidth: number; // decoded pixel size, pre-rotation — 0 while unloaded
  imageHeight: number;
  /** Default false, so callers that predate off-centre crops keep today's
   *  answer. A mirror is only visible here at all once the margins are
   *  asymmetric — see below. */
  flipH?: boolean;
  flipV?: boolean;
}

/** The [min, max] % of the photo's ON-SCREEN width (cmp's own convention)
 *  the divider is allowed to occupy — outside it there's no image, only the
 *  stage's own background showing through fit="contain"'s letterbox/pillarbox
 *  bars, which PhotoStage.tsx/BeforeAfterSlider.tsx's shared `fullW/fullH`
 *  math produces whenever a source or crop aspect falls outside
 *  design/layout.ts's aspectClampMin/Max (landscape crop is 16:9 ≈ 1.78,
 *  already past the 1.5 max — this isn't just a free-crop/extreme-photo edge
 *  case).
 *
 *  This used to collapse to a single half-extent per axis, on the grounds
 *  that "every crop this app produces is centered" — true while the only
 *  producer was cropPresets.ts's centeredCropRect, and false the moment
 *  imaging/CropScreen.tsx let the user choose WHICH part of the photo the
 *  frame sits over. An off-centre crop puts the viewport off-centre inside
 *  the `fullW x fullH` box the image is contained in, so the bar on the left
 *  and the bar on the right are different widths and a symmetric margin is
 *  wrong at both ends. It is now a real interval intersection: where the
 *  rendered image actually lands, clipped to the viewport that is actually
 *  shown.
 *
 *  Three coordinate hops, in this order, and each is easy to get backwards:
 *
 *  1. The image is centred inside the full box, and the viewport sits
 *     `crop.x * fullW` into it — that gives the visible interval in the
 *     card's own (pre-flip, pre-rotation) coordinates.
 *  2. A mirror reflects that interval about the card's centre. This is why
 *     flipH/flipV are parameters now and were not before: reflecting a
 *     symmetric margin is a no-op, reflecting an asymmetric one is not.
 *  3. The quarter turn decides which local axis is the screen's horizontal
 *     one AND which way it runs — 90° reverses it, 270° does not — because
 *     the divider travels in the STAGE's coordinates while the photo turns
 *     underneath it. */
export function visiblePctRange({
  width,
  height,
  rotate,
  crop,
  imageWidth,
  imageHeight,
  flipH = false,
  flipV = false,
}: VisiblePctRangeInput): { min: number; max: number } {
  if (imageWidth <= 0 || imageHeight <= 0 || width <= 0 || height <= 0) {
    return { min: 0, max: 100 };
  }

  const isRotated = rotate === 90 || rotate === 270;
  const imgW = isRotated ? height : width;
  const imgH = isRotated ? width : height;

  const cropRect = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const fullW = imgW / cropRect.width;
  const fullH = imgH / cropRect.height;

  const srcAspect = imageWidth / imageHeight;
  const fullAspect = fullW / fullH;
  const renderedW = srcAspect > fullAspect ? fullW : fullH * srcAspect;
  const renderedH = srcAspect > fullAspect ? fullW / srcAspect : fullH;

  // 1. Where the rendered image lands in card coordinates, clipped to the
  //    viewport. `-crop.x * fullW` is PhotoStage's own `fullX`.
  const localX = intersect(-cropRect.x * fullW + (fullW - renderedW) / 2, renderedW, imgW);
  const localY = intersect(-cropRect.y * fullH + (fullH - renderedH) / 2, renderedH, imgH);

  // 2. Mirrors, about the card's own centre.
  const mirroredX = flipH ? reflect(localX, imgW) : localX;
  const mirroredY = flipV ? reflect(localY, imgH) : localY;

  // 3. The turn. `width` is the screen extent the divider travels across, so
  //    the interval is expressed against that in both branches.
  let screen: Interval;
  if (rotate === 90) {
    screen = reflect(mirroredY, imgH);
  } else if (rotate === 270) {
    screen = mirroredY;
  } else if (rotate === 180) {
    screen = reflect(mirroredX, imgW);
  } else {
    screen = mirroredX;
  }

  return {
    min: clampPct((screen.start / width) * 100),
    max: clampPct((screen.end / width) * 100),
  };
}

interface Interval {
  start: number;
  end: number;
}

/** The part of [start, start + length] that falls inside [0, limit]. A rect
 *  entirely outside collapses to a point rather than inverting, so the
 *  divider has somewhere legal to be instead of a range whose min exceeds
 *  its max. */
function intersect(start: number, length: number, limit: number): Interval {
  const lo = Math.min(Math.max(start, 0), limit);
  const hi = Math.min(Math.max(start + length, 0), limit);
  return hi >= lo ? { start: lo, end: hi } : { start: lo, end: lo };
}

function reflect({ start, end }: Interval, extent: number): Interval {
  return { start: extent - end, end: extent - start };
}
