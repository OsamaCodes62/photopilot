import {
  computeDisplayToSourceTransform,
  computeSmoothPathCommands,
  denormalizeToSource,
  strokesToBaseSpace,
} from '../maskGeometry';
import type { MaskStroke } from '../../domain/types';

describe('computeDisplayToSourceTransform / denormalizeToSource', () => {
  it('a stroke at the visual centre maps to the source centre, on a deliberately non-2:3 photo', () => {
    // A 9:16 photo (very tall) in a 3:4-clamped display box (per ADR-003 §C3,
    // the box's own aspect is clamped to [3/4, 3/2] — this source's aspect,
    // 9/16 = 0.5625, falls outside that range) — this is exactly the shape
    // of photo the plan warns looks fine on a 2:3 reference asset and wrong
    // on everything else.
    const sourceWidth = 1080;
    const sourceHeight = 1920;
    const displayWidth = 300;
    const displayHeight = 400; // 3:4 box

    const transform = computeDisplayToSourceTransform(sourceWidth, sourceHeight, displayWidth, displayHeight);
    const [x, y] = denormalizeToSource([0.5, 0.5], transform, displayWidth, displayHeight);

    expect(x).toBeCloseTo(sourceWidth / 2);
    expect(y).toBeCloseTo(sourceHeight / 2);
  });

  it('maps the visual centre to the source centre even with no letterboxing (aspect ratios match)', () => {
    const transform = computeDisplayToSourceTransform(1200, 1800, 300, 450); // both 2:3
    const [x, y] = denormalizeToSource([0.5, 0.5], transform, 300, 450);
    expect(x).toBeCloseTo(600);
    expect(y).toBeCloseTo(900);
  });

  it('maps display corners through letterboxing correctly (top-left of a letterboxed box is not source (0,0))', () => {
    // Source is wider relative to height than the display box -> letterboxed
    // top and bottom (contain fit).
    const sourceWidth = 1600;
    const sourceHeight = 1200; // 4:3
    const displayWidth = 300;
    const displayHeight = 400; // 3:4 box, clamped per ADR-003 §C3

    const transform = computeDisplayToSourceTransform(sourceWidth, sourceHeight, displayWidth, displayHeight);

    // The display's own top-left corner (0,0) sits in the letterbox padding,
    // not on the photo at all — it denormalises to a negative source y.
    const [, topLeftY] = denormalizeToSource([0, 0], transform, displayWidth, displayHeight);
    expect(topLeftY).toBeLessThan(0);

    // But the centre is still exactly the source's centre.
    const [cx, cy] = denormalizeToSource([0.5, 0.5], transform, displayWidth, displayHeight);
    expect(cx).toBeCloseTo(sourceWidth / 2);
    expect(cy).toBeCloseTo(sourceHeight / 2);
  });
});

describe('computeSmoothPathCommands', () => {
  it('is empty for no points', () => {
    expect(computeSmoothPathCommands([])).toEqual([]);
  });

  it('a single point is a moveTo followed by a near-zero-length lineTo (a filled dot via the round strokeCap)', () => {
    expect(computeSmoothPathCommands([[10, 20]])).toEqual([
      { type: 'moveTo', x: 10, y: 20 },
      { type: 'lineTo', x: 10.01, y: 20 },
    ]);
  });

  it('two points is a moveTo then a lineTo straight to the second (no midpoint to quad through yet)', () => {
    expect(computeSmoothPathCommands([[0, 0], [10, 10]])).toEqual([
      { type: 'moveTo', x: 0, y: 0 },
      { type: 'lineTo', x: 10, y: 10 },
    ]);
  });

  it('three or more points quadTo through the midpoints of each interior segment, then lineTo the last point', () => {
    const commands = computeSmoothPathCommands([
      [0, 0],
      [10, 0],
      [20, 0],
      [30, 0],
    ]);
    expect(commands).toEqual([
      { type: 'moveTo', x: 0, y: 0 },
      { type: 'quadTo', x1: 10, y1: 0, x2: 15, y2: 0 }, // control = pts[1], end = midpoint(pts[1], pts[2])
      { type: 'quadTo', x1: 20, y1: 0, x2: 25, y2: 0 }, // control = pts[2], end = midpoint(pts[2], pts[3])
      { type: 'lineTo', x: 30, y: 0 },
    ]);
  });
});

describe('strokesToBaseSpace', () => {
  // The card PhotoStage lays out is 300 wide by 400 tall (the UNROTATED
  // photo); turned a quarter it presents 400 by 300. A stroke normalised
  // against that presented box has to come back as the point on the card
  // that the card's own rotation will carry to the same place on screen.
  const BASE_W = 300;
  const BASE_H = 400;
  const stroke = (pts: [number, number][], r = 0.13): MaskStroke => ({ pts, r, erase: false });

  it('leaves an unrotated stage completely alone, object identity included', () => {
    const input = [stroke([[0.25, 0.75]])];
    expect(strokesToBaseSpace(input, 0, BASE_W, BASE_H)).toBe(input);
  });

  it('puts the top-left of a quarter-turned display on the card corner that lands there', () => {
    // Turn the card 90 degrees clockwise and its BOTTOM-left corner is what
    // arrives at the display's top-left.
    const [out] = strokesToBaseSpace([stroke([[0, 0]])], 90, BASE_W, BASE_H);
    expect(out.pts[0]).toEqual([0, 1]);
    const [back] = strokesToBaseSpace([stroke([[0, 0]])], 270, BASE_W, BASE_H);
    expect(back.pts[0]).toEqual([1, 0]);
  });

  it('leaves the centre at the centre for every quarter', () => {
    for (const q of [90, 180, 270] as const) {
      const [out] = strokesToBaseSpace([stroke([[0.5, 0.5]])], q, BASE_W, BASE_H);
      expect(out.pts[0][0]).toBeCloseTo(0.5, 6);
      expect(out.pts[0][1]).toBeCloseTo(0.5, 6);
    }
  });

  it('is its own inverse at a half turn', () => {
    const once = strokesToBaseSpace([stroke([[0.2, 0.3]])], 180, BASE_W, BASE_H);
    const twice = strokesToBaseSpace(once, 180, BASE_W, BASE_H);
    expect(twice[0].pts[0][0]).toBeCloseTo(0.2, 6);
    expect(twice[0].pts[0][1]).toBeCloseTo(0.3, 6);
  });

  it('re-expresses the radius against the width that replaced it', () => {
    // r is a fraction of the stage WIDTH (BRUSH_RADII's own note). On screen
    // the brush has to stay the same size, and a quarter turn swaps which
    // card edge that width is measured along.
    const [turned] = strokesToBaseSpace([stroke([[0.5, 0.5]], 0.13)], 90, BASE_W, BASE_H);
    expect(turned.r).toBeCloseTo((0.13 * BASE_H) / BASE_W, 6);
    // ...and the scale the card is drawn at cancels out: display width is
    // BASE_H * scale, card width is BASE_W * scale.
    const scale = 0.5;
    expect(turned.r * BASE_W * scale).toBeCloseTo(0.13 * BASE_H * scale, 6);
  });

  it('leaves the radius alone on a half turn, which swaps no dimension', () => {
    const [turned] = strokesToBaseSpace([stroke([[0.5, 0.5]], 0.22)], 180, BASE_W, BASE_H);
    expect(turned.r).toBe(0.22);
  });

  it('carries erase through untouched', () => {
    const input: MaskStroke[] = [{ pts: [[0.1, 0.1]], r: 0.07, erase: true }];
    expect(strokesToBaseSpace(input, 90, BASE_W, BASE_H)[0].erase).toBe(true);
  });
});
