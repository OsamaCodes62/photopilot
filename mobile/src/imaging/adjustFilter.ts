// mobile/src/imaging/adjustFilter.ts
//
// Step 15: the five adjustment values live in SharedValues so a slider drag
// rebuilds the render pipeline in a worklet, entirely on the UI thread — no
// JS round trip, no debounce. debouncedRenderer.ts's "debounce" never
// actually debounced (a fresh `timerRef` object literal every render meant
// `clearTimeout` always saw null, so it just delayed every call by one
// frame) — deleted rather than reused.
//
// Two separate derived values, not one: the four channel-gain adjustments
// (brightness/contrast/saturation/warmth) compose into one Skia
// ColorMatrix-compatible 4x5 array via colorMatrix.ts's buildColorMatrix
// (now marked 'worklet', see that file — Reanimated's babel plugin only
// auto-worklet-izes the callback passed directly to useDerivedValue, not a
// named function that callback calls). Sharpness has no representation in
// a linear color matrix — it's a spatial 3x3 convolution instead, built via
// Skia.ImageFilter.MakeMatrixConvolution, which is itself worklet-safe (a
// Skia factory call — the same mechanism that lets any Skia prop take a
// SharedValue at all). The kernel (center = 1+4s, edge = -s) is the one
// already proven in src/processing/skiaFilters.ts's applyAcutance — reused
// here, not reinvented.
import { Skia, TileMode } from '@shopify/react-native-skia';
import type { SkImageFilter } from '@shopify/react-native-skia';
import { useDerivedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { buildColorMatrix } from '../rendering/colorMatrix';
import { toAdjustmentValues } from '../domain/adjustAdapter';
import type { Adjustments } from '../domain/types';

export interface AdjustmentSharedValues {
  brightness: SharedValue<number>;
  contrast: SharedValue<number>;
  highlights: SharedValue<number>;
  shadows: SharedValue<number>;
  saturation: SharedValue<number>;
  vibrance: SharedValue<number>;
  warmth: SharedValue<number>;
  tint: SharedValue<number>;
  sharpness: SharedValue<number>;
}

/** Recomputes on the UI thread whenever any of the channel-gain values changes.
 *  Sharpness does not participate here — see useSharpenFilter. */
export function useAdjustColorMatrix(values: AdjustmentSharedValues) {
  return useDerivedValue(() => {
    const domain: Adjustments = {
      brightness: values.brightness.value,
      contrast: values.contrast.value,
      highlights: values.highlights.value,
      shadows: values.shadows.value,
      saturation: values.saturation.value,
      vibrance: values.vibrance.value,
      warmth: values.warmth.value,
      tint: values.tint.value,
      sharpness: 0, // unused by the matrix path
    };
    return buildColorMatrix(toAdjustmentValues(domain));
  }, [values.brightness, values.contrast, values.highlights, values.shadows, values.saturation, values.vibrance, values.warmth, values.tint]);
}

export interface SharpenKernel {
  center: number;
  edge: number;
}

/** `sharpness` is 0..100 (the design's own range, see domain/types.ts) —
 *  scaled to 0..1 then to applyAcutance's own 0..0.6 ceiling so a slider
 *  drag never oversharpens past what that proven kernel was tuned for.
 *  Pulled out as its own pure function (not inlined in useSharpenFilter)
 *  so the actual math is unit-testable without going through Skia at all —
 *  jest-expo's Skia mock does not implement MakeMatrixConvolution. */
export function computeSharpenKernel(sharpnessPercent: number): SharpenKernel | null {
  'worklet';
  const s = Math.min(Math.max(sharpnessPercent / 100, 0), 1) * 0.6;
  if (s <= 0) return null;
  return { center: 1 + 4 * s, edge: -s };
}

/** A 3x3 sharpen convolution, recomputed on the UI thread from sharpness
 *  alone. Null at 0 so a caller can skip attaching the filter entirely
 *  rather than pay for a no-op convolution every frame. Not unit tested
 *  past computeSharpenKernel above: MakeMatrixConvolution is a real native
 *  Skia call with no working jest-expo mock (src/processing/skiaFilters.ts's
 *  own applyAcutance, which this kernel is copied from, has never had jest
 *  coverage either) — verified on-device alongside the rest of Step 15's
 *  acceptance clause. */
export function useSharpenFilter(sharpness: SharedValue<number>): SharedValue<SkImageFilter | null> {
  return useDerivedValue(() => {
    const kernel = computeSharpenKernel(sharpness.value);
    if (!kernel) return null;
    const { center, edge } = kernel;
    return Skia.ImageFilter.MakeMatrixConvolution(
      3,
      3,
      [0, edge, 0, edge, center, edge, 0, edge, 0],
      1,
      0,
      1,
      1,
      TileMode.Clamp,
      false,
      null
    );
  }, [sharpness]);
}
