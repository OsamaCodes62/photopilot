import { fillSpan, valueFromRatio, valuePercent, zeroPercent } from '../valueSliderMath';

describe('zeroPercent', () => {
  it('sits at the centre for a bipolar range (-100..100)', () => {
    expect(zeroPercent(-100, 100)).toBeCloseTo(50);
  });

  it('sits at the left edge for a range whose minimum IS zero (Sharpness, 0..100)', () => {
    expect(zeroPercent(0, 100)).toBeCloseTo(0);
  });
});

describe('fillSpan', () => {
  it('Warmth at -40 fills leftward from centre', () => {
    const { leftPct, widthPct } = fillSpan(-40, -100, 100);
    const zeroPct = zeroPercent(-100, 100); // 50
    const valPct = valuePercent(-40, -100, 100); // 30
    expect(leftPct).toBeCloseTo(valPct); // the fill's left edge is the SMALLER of the two
    expect(leftPct + widthPct).toBeCloseTo(zeroPct); // and it runs up to the zero point
  });

  it('Sharpness at 40 fills rightward from the left edge (its own zero)', () => {
    const { leftPct, widthPct } = fillSpan(40, 0, 100);
    expect(leftPct).toBeCloseTo(0);
    expect(widthPct).toBeCloseTo(40);
  });

  it('at exactly zero, the fill has no width', () => {
    const { widthPct } = fillSpan(0, -100, 100);
    expect(widthPct).toBeCloseTo(0);
  });

  it('a positive bipolar value fills rightward from centre', () => {
    const { leftPct, widthPct } = fillSpan(40, -100, 100);
    expect(leftPct).toBeCloseTo(50); // starts at the zero point (centre)
    expect(widthPct).toBeCloseTo(20); // valuePercent(40) = 70, 70-50=20
  });
});

describe('valueFromRatio', () => {
  it('maps ratio 0..1 onto min..max and rounds to an integer', () => {
    expect(valueFromRatio(0, -100, 100)).toBe(-100);
    expect(valueFromRatio(1, -100, 100)).toBe(100);
    expect(valueFromRatio(0.5, -100, 100)).toBe(0);
    expect(valueFromRatio(0.333, 0, 100)).toBe(33);
  });

  it('clamps ratios outside 0..1', () => {
    expect(valueFromRatio(-0.5, -100, 100)).toBe(-100);
    expect(valueFromRatio(1.5, -100, 100)).toBe(100);
  });
});
