import { estimateMaskCoveragePercent } from '../maskCoverage';

describe('estimateMaskCoveragePercent', () => {
  it('is 0 for no strokes', () => {
    expect(estimateMaskCoveragePercent([], 300, 400)) .toBe(0);
  });

  it('grows as a stroke gets longer, on a 300x400 stage', () => {
    const short = [{ pts: [[0.1, 0.5], [0.2, 0.5]] as [number, number][], r: 0.1, erase: false }];
    const long = [{ pts: [[0.1, 0.5], [0.9, 0.5]] as [number, number][], r: 0.1, erase: false }];
    const shortPct = estimateMaskCoveragePercent(short, 300, 400);
    const longPct = estimateMaskCoveragePercent(long, 300, 400);
    expect(longPct).toBeGreaterThan(shortPct);
  });

  it('a single-point stroke (a tap) is treated as a filled dot, not zero', () => {
    const dot = [{ pts: [[0.5, 0.5]] as [number, number][], r: 0.13, erase: false }];
    expect(estimateMaskCoveragePercent(dot, 300, 400)).toBeGreaterThan(0);
  });

  it('an erase stroke reduces the total painted area back down', () => {
    const paint = [{ pts: [[0.1, 0.5], [0.9, 0.5]] as [number, number][], r: 0.13, erase: false }];
    const paintThenErase = [
      ...paint,
      { pts: [[0.1, 0.5], [0.9, 0.5]] as [number, number][], r: 0.13, erase: true },
    ];
    expect(estimateMaskCoveragePercent(paintThenErase, 300, 400)).toBeLessThan(
      estimateMaskCoveragePercent(paint, 300, 400)
    );
  });

  it('never exceeds 100 even when strokes wildly overlap the whole photo', () => {
    const strokes = Array.from({ length: 40 }, () => ({
      pts: [[0, 0], [1, 1]] as [number, number][],
      r: 0.3,
      erase: false,
    }));
    expect(estimateMaskCoveragePercent(strokes, 300, 400)).toBe(100);
  });

  it('is 0 when the stage has no measured size yet', () => {
    const strokes = [{ pts: [[0.1, 0.5], [0.9, 0.5]] as [number, number][], r: 0.13, erase: false }];
    expect(estimateMaskCoveragePercent(strokes, 0, 0)).toBe(0);
  });
});
