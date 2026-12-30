import { toAdjustmentValues } from '../adjustAdapter';
import { DEFAULT_ADJUSTMENTS } from '../../core/defaults';
import type { Adjustments } from '../types';

function adj(overrides: Partial<Adjustments>): Adjustments {
  return { brightness: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0, vibrance: 0, warmth: 0, tint: 0, sharpness: 0, ...overrides };
}

describe('toAdjustmentValues', () => {
  it('maps all nine parameters at both extremes', () => {
    const max = toAdjustmentValues(
      adj({ brightness: 100, contrast: 100, highlights: 100, shadows: 100, saturation: 100, vibrance: 100, warmth: 100, tint: 100, sharpness: 100 }),
    );
    expect(max.exposure).toBeCloseTo(1);
    expect(max.contrast).toBeCloseTo(1);
    expect(max.highlights).toBeCloseTo(1);
    expect(max.shadows).toBeCloseTo(1);
    expect(max.saturation).toBeCloseTo(1);
    expect(max.vibrance).toBeCloseTo(1);
    expect(max.temperature).toBe(100);
    expect(max.tint).toBe(100);
    expect(max.sharpness).toBeCloseTo(1);

    const min = toAdjustmentValues(
      adj({ brightness: -100, contrast: -100, highlights: -100, shadows: -100, saturation: -100, vibrance: -100, warmth: -100, tint: -100, sharpness: 0 }),
    );
    expect(min.exposure).toBeCloseTo(-1);
    expect(min.contrast).toBeCloseTo(-1);
    expect(min.highlights).toBeCloseTo(-1);
    expect(min.shadows).toBeCloseTo(-1);
    expect(min.saturation).toBeCloseTo(-1);
    expect(min.vibrance).toBeCloseTo(-1);
    expect(min.temperature).toBe(-100);
    expect(min.tint).toBe(-100);
    expect(min.sharpness).toBe(0);
  });

  it('the neutral point maps to PhotoLab defaults for all nine owned fields', () => {
    const result = toAdjustmentValues(adj({}));
    expect(result.exposure).toBe(0);
    expect(result.contrast).toBe(0);
    expect(result.highlights).toBe(0);
    expect(result.shadows).toBe(0);
    expect(result.saturation).toBe(0);
    expect(result.vibrance).toBe(0);
    expect(result.temperature).toBe(0);
    expect(result.tint).toBe(0);
    expect(result.sharpness).toBe(0);
  });

  it('leaves the 4 unmapped AdjustmentValues fields at PhotoLab defaults untouched', () => {
    const result = toAdjustmentValues(adj({ brightness: 50 }));
    expect(result.whites).toBe(DEFAULT_ADJUSTMENTS.whites);
    expect(result.blacks).toBe(DEFAULT_ADJUSTMENTS.blacks);
    expect(result.clarity).toBe(DEFAULT_ADJUSTMENTS.clarity);
    expect(result.texture).toBe(DEFAULT_ADJUSTMENTS.texture);
  });
});
