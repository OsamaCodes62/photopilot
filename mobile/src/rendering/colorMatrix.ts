import type { AdjustmentValues } from '../core/types';

// The Worklets babel plugin captures a worklet's closure by value at the
// point it is DEFINED, not via normal JS hoisting/lexical scope — so a
// worklet-marked helper must be defined ABOVE any worklet that calls it in
// this file, or the caller captures `undefined` for it (confirmed: moving
// buildColorMatrix below these five broke it with "identityMatrix is not a
// function" under the exact same source that type-checks and runs fine
// outside a worklet transform). See imaging/adjustFilter.ts for why these
// need 'worklet' at all.

function identityMatrix(): number[] {
  'worklet';
  return [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
}

function scaleMatrix(s: number): number[] {
  'worklet';
  return [s, 0, 0, 0, 0, 0, s, 0, 0, 0, 0, 0, s, 0, 0, 0, 0, 0, 1, 0];
}

function contrastMatrix(c: number, offset: number): number[] {
  'worklet';
  return [c, 0, 0, 0, offset, 0, c, 0, 0, offset, 0, 0, c, 0, offset, 0, 0, 0, 1, 0];
}

function multiplyMatrix(a: number[], b: number[]): number[] {
  'worklet';
  const result = new Array(20).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 5; col++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[row * 5 + k] * b[k * 5 + col];
      }
      if (col === 4) {
        sum += a[row * 5 + 4];
      }
      result[row * 5 + col] = sum;
    }
  }
  return result;
}

function applyOffset(matrix: number[], offset: number[]): number[] {
  'worklet';
  // Same 8-bit-vs-normalised bug as contrastOffset above: the matrix's 5th
  // column is 0-1, so an offset must not be scaled by 255.
  const result = [...matrix];
  for (let i = 0; i < 3; i++) {
    result[i * 5 + 4] += offset[i];
  }
  return result;
}

/** Build a 4x5 color matrix from adjustment values for Skia ColorMatrix filter.
 *  Marked 'worklet' (as are the private helpers above it calls) so
 *  imaging/adjustFilter.ts can call it from inside a useDerivedValue on the
 *  UI thread — Reanimated's babel plugin only auto-worklet-izes the
 *  callback passed directly to a hook, not functions that callback calls. */
export function buildColorMatrix(adj: AdjustmentValues): number[] {
  'worklet';
  const exposure = Math.pow(2, adj.exposure);
  const contrast = 1 + adj.contrast;
  // Skia's ColorMatrix (Skia.ColorFilter.MakeMatrix / <ColorMatrix>) takes the
  // 5th column in NORMALISED 0-1 units, not 0-255. CSS contrast() pivots at 0.5
  // normalised; the previous `128 * (1 - contrast)` was an 8-bit-scale offset
  // sitting in a 0-1 slot, which blows the image out by ~255x for any non-zero
  // contrast. See plan/05-milestone-1.md Step 11.
  const contrastOffset = 0.5 * (1 - contrast);

  const sat = 1 + adj.saturation;
  const vibrance = 1 + adj.vibrance * 0.5;
  const effectiveSat = sat * vibrance;

  const lumR = 0.2126;
  const lumG = 0.7152;
  const lumB = 0.0722;
  const satMatrix = [
    lumR + (1 - lumR) * effectiveSat,
    lumG * (1 - effectiveSat),
    lumB * (1 - effectiveSat),
    0,
    0,
    lumR * (1 - effectiveSat),
    lumG + (1 - lumG) * effectiveSat,
    lumB * (1 - effectiveSat),
    0,
    0,
    lumR * (1 - effectiveSat),
    lumG * (1 - effectiveSat),
    lumB + (1 - lumB) * effectiveSat,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
  ];

  const temp = adj.temperature * 0.01;
  const tint = adj.tint * 0.01;
  const tempMatrix = [
    1 + temp,
    0,
    -temp * 0.5,
    0,
    0,
    0,
    1 + tint * 0.3,
    -tint * 0.3,
    0,
    0,
    -temp * 0.5,
    -tint * 0.3,
    1 - temp,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
  ];

  const highlights = adj.highlights * 0.5;
  const shadows = adj.shadows * 0.5;
  const whites = adj.whites * 0.3;
  const blacks = adj.blacks * 0.3;

  const toneOffset = [
    shadows + blacks,
    shadows + blacks,
    shadows + blacks,
    0,
    highlights + whites,
  ];

  const clarity = 1 + adj.clarity * 0.3;
  const texture = 1 + adj.texture * 0.2;
  const sharpness = 1 + adj.sharpness * 0.15;
  const detailBoost = clarity * texture * sharpness;

  let result = identityMatrix();

  result = multiplyMatrix(result, scaleMatrix(exposure));
  result = multiplyMatrix(result, contrastMatrix(contrast, contrastOffset));
  result = multiplyMatrix(result, satMatrix);
  result = multiplyMatrix(result, tempMatrix);
  result = applyOffset(result, toneOffset);
  result = multiplyMatrix(result, scaleMatrix(detailBoost));

  return result;
}

export function curveToLUT(points: { x: number; y: number }[]): number[] {
  const lut = new Array(256);
  const sorted = [...points].sort((a, b) => a.x - b.x);

  for (let i = 0; i < 256; i++) {
    let j = 0;
    while (j < sorted.length - 1 && sorted[j + 1].x < i) j++;

    if (j >= sorted.length - 1) {
      lut[i] = sorted[sorted.length - 1].y / 255;
    } else {
      const t = (i - sorted[j].x) / (sorted[j + 1].x - sorted[j].x || 1);
      lut[i] = (sorted[j].y + t * (sorted[j + 1].y - sorted[j].y)) / 255;
    }
  }

  return lut;
}

/**
 * NOT a curve. This collapses a 256-entry LUT to a single average scalar and
 * applies it as a uniform brightness gain — a curve's name on a brightness
 * slider's behaviour. PhotoPilot ships Curves as a "SOON" row (not
 * implemented) and its own adjustment pipeline (src/domain/adjustAdapter.ts)
 * must never call this. Kept only because the quarantined
 * src/rendering/filterPipeline.ts still imports it and quarantined code stays
 * compiling — see plan/05-milestone-1.md Step 11 and ADR-003.
 */
export function applyCurveMatrix(
  baseMatrix: number[],
  rgbLUT: number[]
): number[] {
  const avgScale =
    rgbLUT.reduce((sum, v, i) => sum + v * i, 0) / rgbLUT.reduce((s, v) => s + v, 0) / 255;
  return multiplyMatrix(baseMatrix, scaleMatrix(avgScale || 1));
}
