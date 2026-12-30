// mobile/src/imaging/maskGeometry.ts
//
// The coordinate trap that ships silently (plan/05-milestone-1.md Step 17,
// hard piece 2): normalised points survive re-render at the same aspect
// ratio, but they are normalised against the DISPLAYED stage. Per ADR-003
// §C3 the stage box is contain-fit (not cover), so on any source photo
// whose aspect falls outside the box's own clamp [3/4, 3/2] there is real
// letterbox padding, and normalised (0,0) is not the source image's (0,0).
// This is exactly the class of bug that looks right on a 2:3 reference
// photo and is wrong on every real user photo that isn't — hence the
// deliberately non-2:3 test fixture below.
import type { DisplayToSourceTransform, MaskStroke } from '../domain/types';

/** Radii the design specifies, as a fraction of the stage WIDTH specifically
 *  — not min(width, height). */
export const BRUSH_RADII = { small: 0.07, medium: 0.13, large: 0.22 } as const;

/** Computed once per (source, display-box) pair — typically on stage layout
 *  and on rotation, not per stroke sample. */
export function computeDisplayToSourceTransform(
  sourceWidth: number,
  sourceHeight: number,
  displayWidth: number,
  displayHeight: number
): DisplayToSourceTransform {
  const containScale = Math.min(displayWidth / sourceWidth, displayHeight / sourceHeight);
  const renderedWidth = sourceWidth * containScale;
  const renderedHeight = sourceHeight * containScale;
  const letterboxX = (displayWidth - renderedWidth) / 2;
  const letterboxY = (displayHeight - renderedHeight) / 2;
  const scale = 1 / containScale; // display px -> source px

  return {
    offsetX: letterboxX * scale, // the letterbox padding, expressed in source px
    offsetY: letterboxY * scale,
    scale,
  };
}

/** A point normalised 0..1 against the DISPLAYED stage -> source pixels. */
export function denormalizeToSource(
  point: readonly [number, number],
  transform: DisplayToSourceTransform,
  displayWidth: number,
  displayHeight: number
): [number, number] {
  'worklet';
  const [nx, ny] = point;
  return [
    nx * displayWidth * transform.scale - transform.offsetX,
    ny * displayHeight * transform.scale - transform.offsetY,
  ];
}

/** Mask strokes are normalised against the DISPLAYED stage — the already-
 *  rotated box BrushMaskScreen.tsx drew them on, and the same box
 *  EditorScreen.tsx denormalises them against when it builds the MaskSpec.
 *  PhotoStage.tsx no longer HAS that box as a view: it lays the photo out
 *  unrotated and turns the whole card with a transform (see its geometry
 *  note for why), so the overlay that replays these strokes has to be
 *  handed them in the card's own upright space and let the card's own
 *  rotation put them back where the user painted them.
 *
 *  A quarter turn of the unit square, nothing more — plus the radius, which
 *  the design defines as a fraction of the stage WIDTH specifically, so it
 *  has to be re-expressed against the width that replaces it.
 *
 *  This is display-side only. The strokes themselves, and everything the
 *  export path does with them, stay in display space exactly as before. */
export function strokesToBaseSpace(
  strokes: readonly MaskStroke[],
  rotate: 0 | 90 | 180 | 270,
  baseWidth: number,
  baseHeight: number
): MaskStroke[] {
  if (rotate === 0) return strokes as MaskStroke[];
  const swapped = rotate === 90 || rotate === 270;
  const radiusScale = swapped && baseWidth > 0 ? baseHeight / baseWidth : 1;
  return strokes.map((stroke) => ({
    ...stroke,
    r: stroke.r * radiusScale,
    pts: stroke.pts.map(([x, y]): [number, number] => {
      if (rotate === 90) return [y, 1 - x];
      if (rotate === 180) return [1 - x, 1 - y];
      return [1 - y, x];
    }),
  }));
}

// --------------------------------------------------------- stroke smoothing

export type PathCommand =
  | { type: 'moveTo'; x: number; y: number }
  | { type: 'quadTo'; x1: number; y1: number; x2: number; y2: number }
  | { type: 'lineTo'; x: number; y: number };

/** The command sequence for one smoothed stroke, as plain data — pulled out
 *  of imaging/MaskCanvas.tsx so the smoothing math (quadTo through
 *  midpoints for smooth joins; a near-zero-length segment for a single
 *  tap's dot, since a round strokeCap on that renders as a filled circle —
 *  the same trick as design/icons/errorMark.tsx) is unit-testable without a
 *  real SkPath. MaskCanvas.tsx replays these onto one. */
export function computeSmoothPathCommands(points: readonly (readonly [number, number])[]): PathCommand[] {
  'worklet';
  if (points.length === 0) return [];
  const [x0, y0] = points[0];
  if (points.length === 1) {
    return [
      { type: 'moveTo', x: x0, y: y0 },
      { type: 'lineTo', x: x0 + 0.01, y: y0 },
    ];
  }
  const commands: PathCommand[] = [{ type: 'moveTo', x: x0, y: y0 }];
  for (let i = 1; i < points.length - 1; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    commands.push({ type: 'quadTo', x1, y1, x2: (x1 + x2) / 2, y2: (y1 + y2) / 2 });
  }
  const [lastX, lastY] = points[points.length - 1];
  commands.push({ type: 'lineTo', x: lastX, y: lastY });
  return commands;
}
