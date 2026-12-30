// mobile/src/design/components/valueSliderMath.ts
//
// Step 21. PhotoLab's src/ui/components/Slider.tsx fills `width: normalized
// * 100%` anchored to the track's LEFT edge. The design fills from the
// parameter's ZERO POINT outward — a behaviour change, not a restyle: at
// Warmth -40 the fill runs leftward from centre; at Sharpness 40 it runs
// rightward from the left edge (Sharpness's own zero). Both are the same
// formula once "zero" is expressed as a percentage along the track, which
// is exactly what zeroPercent does — it needs no special-casing per
// parameter, since Sharpness's zero (0) simply happens to sit at its own
// range minimum.
export function zeroPercent(min: number, max: number): number {
  'worklet';
  return ((0 - min) / (max - min)) * 100;
}

export function valuePercent(value: number, min: number, max: number): number {
  'worklet';
  return ((value - min) / (max - min)) * 100;
}

export interface FillSpan {
  leftPct: number;
  widthPct: number;
}

export function fillSpan(value: number, min: number, max: number): FillSpan {
  'worklet';
  const zeroPct = zeroPercent(min, max);
  const valPct = valuePercent(value, min, max);
  return { leftPct: Math.min(zeroPct, valPct), widthPct: Math.abs(valPct - zeroPct) };
}

/** Integers, not `Math.round(v*100)/100` — the design's own five parameters
 *  are whole numbers (domain/types.ts's Adjustments), unlike PhotoLab's
 *  0-1-scale AdjustmentValues this primitive is not talking to at all. */
export function valueFromRatio(ratio: number, min: number, max: number): number {
  'worklet';
  if (!Number.isFinite(ratio)) {
    return min;
  }
  const clamped = Math.max(0, Math.min(1, ratio));
  return Math.round(min + clamped * (max - min));
}
