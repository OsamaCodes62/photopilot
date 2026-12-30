// mobile/src/imaging/maskCoverage.ts
//
// The brush mask screen's "Painted · N% of photo" readout (design_handoff_
// brush_mask_edit_flow/README.md's §3, "Coverage % recomputed on each stroke
// end (mask pixels / image pixels)"). That phrasing describes a real pixel
// count — reading the mask canvas's rendered alpha back off the GPU via an
// offscreen Skia surface, which this codebase's own Skia work (MaskCanvas.tsx,
// PhotoStage.tsx) shows is achievable in principle. It is NOT what this file
// does, on purpose: this is a cosmetic readout, not a generation input (the
// real mask sent to the provider is still the strokes themselves, unchanged,
// per ADR-002 — nothing here feeds back into what gets painted or sent), and
// the honest-capability discipline ADR-002 applies to the mask's semantic
// power ("brush selection", never "pixel-perfect masking") applies just as
// much to a percentage the user reads off the screen. So: this is a stated
// APPROXIMATION, not a pixel count.
//
// Each stroke is treated as a capsule (a ribbon of width `2r` swept along the
// stroke's polyline, ignoring the rounded end caps' small extra area) and its
// area is added — or, for an erase stroke, subtracted — from a running total,
// which is then expressed as a fraction of the image's total area. Overlapping
// strokes are NOT de-duplicated (two passes over the same spot count twice),
// so this over-counts on dense scribbling; it is clamped to [0, 100] so it
// never reads a nonsense value. Good enough to tell a user roughly how much
// they've painted; not a substitute for an actual pixel readback.
import type { MaskStroke } from '../domain/types';

/** `pts`/`r` are normalised against the DISPLAYED stage exactly as MaskCanvas.tsx
 *  paints them (see that file and maskGeometry.ts) — `width`/`height` are that
 *  same stage's pixel size, not the source photo's. Returns an integer 0-100. */
export function estimateMaskCoveragePercent(strokes: readonly MaskStroke[], width: number, height: number): number {
  if (width <= 0 || height <= 0 || strokes.length === 0) return 0;

  const imageArea = width * height;
  let paintedArea = 0;

  for (const stroke of strokes) {
    const diameterPx = 2 * stroke.r * width;
    const strokeArea = strokeAreaPx(stroke.pts, width, height, diameterPx);
    paintedArea += stroke.erase ? -strokeArea : strokeArea;
  }

  const fraction = Math.max(0, Math.min(1, paintedArea / imageArea));
  return Math.round(fraction * 100);
}

function strokeAreaPx(pts: readonly (readonly [number, number])[], width: number, height: number, diameterPx: number): number {
  if (pts.length === 0) return 0;
  if (pts.length === 1) {
    // A single tap/dot: MaskCanvas.tsx's computeSmoothPathCommands renders
    // this as a filled circle via a round stroke cap, not a ribbon.
    const r = diameterPx / 2;
    return Math.PI * r * r;
  }

  let lengthPx = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const dx = (x1 - x0) * width;
    const dy = (y1 - y0) * height;
    lengthPx += Math.sqrt(dx * dx + dy * dy);
  }
  return lengthPx * diameterPx;
}
