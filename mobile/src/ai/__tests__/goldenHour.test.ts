import { buildGoldenHourMatrix } from '../goldenHour';

describe('buildGoldenHourMatrix', () => {
  it('is a fixed recipe with no parameters: two calls return identical matrices', () => {
    expect(buildGoldenHourMatrix()).toEqual(buildGoldenHourMatrix());
  });

  it('keeps the offset column in Skia\'s normalised 0-1 range', () => {
    const m = buildGoldenHourMatrix();
    expect(Math.abs(m[4])).toBeLessThanOrEqual(1);
    expect(Math.abs(m[9])).toBeLessThanOrEqual(1);
    expect(Math.abs(m[14])).toBeLessThanOrEqual(1);
  });

  it('leaves the alpha row at identity', () => {
    const m = buildGoldenHourMatrix();
    expect(m.slice(15, 20)).toEqual([0, 0, 0, 1, 0]);
  });

  it('warms mid-gray: red boosted above blue, without blowing out the channel range', () => {
    const m = buildGoldenHourMatrix();
    const apply = (v: number) => ({
      r: m[0] * v + m[1] * v + m[2] * v + m[4],
      g: m[5] * v + m[6] * v + m[7] * v + m[9],
      b: m[10] * v + m[11] * v + m[12] * v + m[14],
    });

    const gray = apply(0.5);
    expect(gray.r).toBeGreaterThan(0.5);
    expect(gray.b).toBeLessThan(gray.r);

    const white = apply(1.0);
    for (const channel of [white.r, white.g, white.b]) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1.2); // small headroom; Skia clamps when painting
    }
  });
});
