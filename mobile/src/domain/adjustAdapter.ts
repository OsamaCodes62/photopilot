// mobile/src/domain/adjustAdapter.ts — pure, no store involved.
//
// Converts PhotoPilot's nine design-integer adjustments into PhotoLab's
// AdjustmentValues, the input type of buildColorMatrix() in
// src/rendering/colorMatrix.ts — the one piece of the render pipeline
// PhotoPilot keeps. The other 4 fields stay at PhotoLab's own defaults so
// buildColorMatrix compiles and behaves exactly as it does for every other
// consumer; this adapter neither knows nor cares that those consumers exist.
//
// Mapping table (see plan/02-architecture.md §4.5, plan/00-pushback.md §4.5):
//
// | Design (shown to user) | Range     | -> AdjustmentValues | Note |
// |-------------------------|-----------|---------------------|------|
// | Brightness              | -100..100 | exposure = v/100    | Design's CSS reference is brightness(1 + v/220), ~±0.45 stops. Do NOT map to the declared ±2. |
// | Contrast                 | -100..100 | contrast = v/100    | |
// | Highlights               | -100..100 | highlights = v/100  | colorMatrix multiplies by 0.5 before use. |
// | Shadows                  | -100..100 | shadows = v/100     | colorMatrix multiplies by 0.5 before use. |
// | Saturation               | -100..100 | saturation = v/100  | Rec.709 matrix in colorMatrix.ts is byte-identical to CSS saturate(), so this maps 1:1. |
// | Vibrance                 | -100..100 | vibrance = v/100    | colorMatrix applies as a saturation boost multiplier. |
// | Warmth                   | -100..100 | temperature = v     | The only clean pass-through (colorMatrix scales by 0.01). |
// | Tint                     | -100..100 | tint = v            | Pass-through like warmth; colorMatrix scales by 0.01. |
// | Sharpness                | 0..100    | sharpness = v/100   | Matrix-side value only — real sharpening is a separate ImageFilter (Step 15), not this matrix. |
import type { AdjustmentValues } from '../core/types';
import { DEFAULT_ADJUSTMENTS } from '../core/defaults';
import type { Adjustments } from './types';

/** Marked 'worklet' so imaging/adjustFilter.ts can call it from inside a
 *  useDerivedValue on the UI thread — see colorMatrix.ts's buildColorMatrix
 *  for why this needs the explicit pragma. */
export function toAdjustmentValues(a: Adjustments): AdjustmentValues {
  'worklet';
  return {
    exposure: (a.brightness ?? 0) / 100,
    contrast: (a.contrast ?? 0) / 100,
    highlights: (a.highlights ?? 0) / 100,
    shadows: (a.shadows ?? 0) / 100,
    whites: 0,
    blacks: 0,
    temperature: a.warmth ?? 0,
    tint: a.tint ?? 0,
    vibrance: (a.vibrance ?? 0) / 100,
    saturation: (a.saturation ?? 0) / 100,
    clarity: 0,
    texture: 0,
    sharpness: (a.sharpness ?? 0) / 100,
  };
}
