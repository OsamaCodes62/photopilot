import { PRESET_ASPECT, PRESET_ORDER } from '../cropPresets';

// The rect-building tests that used to live here went with
// centeredCropRect/cropRectForPreset — the maths that turns a ratio into a
// window onto the photo is imaging/cropGeometry.ts's now, and is tested
// there against the gesture that produces it. What is left in this module is
// the list itself, and the two things about it that other code depends on.

describe('crop presets', () => {
  it('offers Original first — the ratio you start from, before choosing another', () => {
    expect(PRESET_ORDER[0]).toBe('free');
  });

  it('gives every preset an aspect, and only Original the null that means "the photo\'s own"', () => {
    for (const key of PRESET_ORDER) {
      const aspect = PRESET_ASPECT[key];
      if (key === 'free') {
        expect(aspect).toBeNull();
      } else {
        expect(aspect).toBeGreaterThan(0);
      }
    }
  });

  it('names ratios the way the strip shows them — 4:5 is taller than wide, 16:9 wider than tall', () => {
    expect(PRESET_ASPECT.square).toBe(1);
    expect(PRESET_ASPECT.portrait).toBeLessThan(1);
    expect(PRESET_ASPECT.story).toBeLessThan(PRESET_ASPECT.portrait as number);
    expect(PRESET_ASPECT.landscape).toBeGreaterThan(1);
  });

  it('every key in the order has an aspect entry and vice versa', () => {
    expect(Object.keys(PRESET_ASPECT).sort()).toEqual([...PRESET_ORDER].sort());
  });
});
