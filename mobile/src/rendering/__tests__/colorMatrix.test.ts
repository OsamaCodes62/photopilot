import { buildColorMatrix } from '../colorMatrix';
import { DEFAULT_ADJUSTMENTS } from '../../core/defaults';

// Regression test for the Step 11 bug fix: Skia's ColorMatrix 5th column is
// normalised 0-1, not 0-255. A `contrast: +100` (design's max) previously blew
// the image out by ~255x because contrastOffset was computed on an 8-bit scale.
describe('buildColorMatrix contrast fix', () => {
  it('keeps the offset column in 0-1 range at contrast +1 (design max)', () => {
    const matrix = buildColorMatrix({ ...DEFAULT_ADJUSTMENTS, contrast: 1 });
    // 5th column entries are indices 4, 9, 14 (R, G, B rows) in a 4x5 matrix.
    const offsets = [matrix[4], matrix[9], matrix[14]];
    for (const o of offsets) {
      expect(Math.abs(o)).toBeLessThanOrEqual(1);
    }
  });

  it('keeps the offset column in 0-1 range at contrast -1 (design min)', () => {
    const matrix = buildColorMatrix({ ...DEFAULT_ADJUSTMENTS, contrast: -1 });
    const offsets = [matrix[4], matrix[9], matrix[14]];
    for (const o of offsets) {
      expect(Math.abs(o)).toBeLessThanOrEqual(1);
    }
  });

  it('contrast 0 (neutral) produces an all-zero offset column', () => {
    const matrix = buildColorMatrix({ ...DEFAULT_ADJUSTMENTS, contrast: 0 });
    expect(matrix[4]).toBeCloseTo(0);
    expect(matrix[9]).toBeCloseTo(0);
    expect(matrix[14]).toBeCloseTo(0);
  });
});
