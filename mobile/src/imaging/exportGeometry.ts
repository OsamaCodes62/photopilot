// mobile/src/imaging/exportGeometry.ts
//
// Pure math for the export bake, split out of exporter.ts for the same
// reason beforeAfterGeometry.ts is split out of BeforeAfterSlider.tsx:
// jest-expo's Skia mock has no loaded CanvasKit, so anything that touches
// Skia cannot be mounted in Jest at all. The part that is easy to get
// backwards — which axis a quarter turn swaps, and how a normalised crop
// lands on the decoded pixels — gets a test; the drawing does not.
//
// The output is at the SOURCE aspect, cropped, at the source's own pixel
// count. ADR-003 §C2's photo-stage row: "Export at source aspect" — the
// design's 3:4 export sizes would crop the user's photograph to a ratio
// they never composed in. The stage's aspect clamp (stageGeometry.ts) is a
// display concern and deliberately has no counterpart here.
import type { NormalisedRect } from '../domain/types';

export interface ExportLayoutInput {
  /** The DECODED image's own pixel size — not project.source. An AI version
   *  comes back at whatever the provider returned, and the crop is
   *  normalised, so it applies proportionally to either. */
  imageWidth: number;
  imageHeight: number;
  crop: NormalisedRect | null;
  rotate: 0 | 90 | 180 | 270;
}

export interface ExportLayout {
  /** The source rectangle to lift out of the decoded image, in its pixels. */
  srcX: number;
  srcY: number;
  srcWidth: number;
  srcHeight: number;
  /** The file's own pixel size — the source rect, with the axes swapped by a
   *  quarter turn. */
  outWidth: number;
  outHeight: number;
}

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

export function computeExportLayout({
  imageWidth,
  imageHeight,
  crop,
  rotate,
}: ExportLayoutInput): ExportLayout {
  const w = Math.max(1, Math.floor(imageWidth));
  const h = Math.max(1, Math.floor(imageHeight));

  const rect = crop ?? { x: 0, y: 0, width: 1, height: 1 };
  const x = clamp01(rect.x);
  const y = clamp01(rect.y);
  // Clamped against the offset, not against 1 on its own: a rect that starts
  // at 0.8 and is 0.4 wide would otherwise read 0.4 of the image from a
  // point only 0.2 from its edge, and drawImageRect with a src rect hanging
  // off the image samples the clamp colour into the result.
  const width = clamp01(Math.min(rect.width, 1 - x));
  const height = clamp01(Math.min(rect.height, 1 - y));

  const srcX = Math.round(x * w);
  const srcY = Math.round(y * h);
  const srcWidth = Math.max(1, Math.min(Math.round(width * w), w - srcX));
  const srcHeight = Math.max(1, Math.min(Math.round(height * h), h - srcY));

  const quarterTurned = rotate === 90 || rotate === 270;
  return {
    srcX,
    srcY,
    srcWidth,
    srcHeight,
    outWidth: quarterTurned ? srcHeight : srcWidth,
    outHeight: quarterTurned ? srcWidth : srcHeight,
  };
}
