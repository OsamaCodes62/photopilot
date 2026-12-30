// mobile/src/ai/goldenHour.ts
//
// The design's own documented mock recipe (design_handoff_photopilot's
// README, "The after images are simulated"): a fixed CSS filter chain plus
// two gradient overlays. Reproducing it with Skia on the real source is what
// makes the mock's output a genuinely different image rather than a
// placeholder — see plan/05-milestone-1.md Step 14. This module is pure
// (no Skia import) so the matrix math is unit-testable without a native
// runtime; renderGoldenHour.ts is the Skia-touching consumer.
//
// CSS `filter` functions compose left-to-right — each one operates on the
// PREVIOUS function's output, so the first listed is applied first. The
// matrix composition below mirrors rendering/colorMatrix.ts's
// multiplyMatrix(a, b) convention: it applies b's transform, then a's.

const FILTER_CHAIN = {
  saturate: 1.16,
  contrast: 1.06,
  brightness: 1.02,
  sepia: 0.1,
} as const;

function identityMatrix(): number[] {
  return [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];
}

/** CSS saturate(s) — byte-identical to the Rec.709 matrix already in
 *  rendering/colorMatrix.ts (see plan/03-design-system.md's filter table). */
function saturateMatrix(s: number): number[] {
  const lumR = 0.2126;
  const lumG = 0.7152;
  const lumB = 0.0722;
  return [
    lumR + (1 - lumR) * s, lumG * (1 - s), lumB * (1 - s), 0, 0,
    lumR * (1 - s), lumG + (1 - lumG) * s, lumB * (1 - s), 0, 0,
    lumR * (1 - s), lumG * (1 - s), lumB + (1 - lumB) * s, 0, 0,
    0, 0, 0, 1, 0,
  ];
}

/** CSS contrast(c): (input - 0.5) * c + 0.5, in Skia's normalised 0-1 fifth
 *  column — same offset formula as rendering/colorMatrix.ts's fix. */
function contrastMatrix(c: number): number[] {
  const offset = 0.5 * (1 - c);
  return [
    c, 0, 0, 0, offset,
    0, c, 0, 0, offset,
    0, 0, c, 0, offset,
    0, 0, 0, 1, 0,
  ];
}

/** CSS brightness(b): input * b, no offset. */
function brightnessMatrix(b: number): number[] {
  return [b, 0, 0, 0, 0, 0, b, 0, 0, 0, 0, 0, b, 0, 0, 0, 0, 0, 1, 0];
}

/** CSS sepia(amount) per the W3C Filter Effects spec: a linear interpolation
 *  between identity and the full-sepia matrix. */
function sepiaMatrix(amount: number): number[] {
  const full = [
    0.393, 0.769, 0.189, 0, 0,
    0.349, 0.686, 0.168, 0, 0,
    0.272, 0.534, 0.131, 0, 0,
    0, 0, 0, 1, 0,
  ];
  const identity = identityMatrix();
  return full.map((v, i) => identity[i] + (v - identity[i]) * amount);
}

/** Applies `b`'s transform first, then `a`'s — matches the semantics already
 *  established by rendering/colorMatrix.ts's multiplyMatrix helper. */
function compose(a: number[], b: number[]): number[] {
  const result = new Array(20).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 5; col++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[row * 5 + k] * b[k * 5 + col];
      if (col === 4) sum += a[row * 5 + 4];
      result[row * 5 + col] = sum;
    }
  }
  return result;
}

/** `saturate(1.16) contrast(1.06) brightness(1.02) sepia(.1)`, composed in
 *  that order. A fixed recipe with no parameters — deterministic by
 *  construction, so two calls always return an identical array. */
export function buildGoldenHourMatrix(): number[] {
  let result = saturateMatrix(FILTER_CHAIN.saturate);
  result = compose(contrastMatrix(FILTER_CHAIN.contrast), result);
  result = compose(brightnessMatrix(FILTER_CHAIN.brightness), result);
  result = compose(sepiaMatrix(FILTER_CHAIN.sepia), result);
  return result;
}

/** The two gradient overlays from the design handoff README ("The after
 *  images are simulated"): a `multiply` warm gradient from the top, and a
 *  `screen` glow positioned like a sun. Plain data — renderGoldenHour.ts
 *  turns this into Skia shaders; nothing here touches Skia. */
export const GOLDEN_HOUR_GRADIENT = {
  multiply: {
    // linear-gradient(180deg, ...) — 180deg runs top (y=0) to bottom.
    colors: ['#FFAA4A', '#FF9247', 'rgba(255,168,108,0.44)', 'rgba(255,168,108,0)'],
    stops: [0, 0.24, 0.45, 0.6],
    opacity: 0.92,
  },
  screen: {
    // radial-gradient(..., at 74% 18%). CSS's default sizing (farthest-corner)
    // has no single-number Skia equivalent; approximated as a fraction of the
    // image diagonal. This drives a demo-only mock transform, not a
    // pixel-exact port of the prototype.
    center: { xFrac: 0.74, yFrac: 0.18 },
    colors: ['rgba(255,226,164,0.6)', 'rgba(255,226,164,0)'],
    stops: [0, 1],
    diagonalFrac: 0.54,
  },
} as const;
