import {
  fitMorph,
  quarterFitScale,
  rotationDelta,
  rotatedSource,
  turnScale,
  unrotatedSource,
  visibleSize,
} from '../geometryTransition';
import { computeStageBox } from '../stageGeometry';

describe('rotationDelta', () => {
  it('takes the short way round, so rotate-left reads as a left turn', () => {
    // 0 -> 270 is the Rotate-left button. +270 would spin three quarters
    // clockwise to reach the same place.
    expect(rotationDelta(0, 270)).toBe(-90);
    expect(rotationDelta(270, 0)).toBe(90);
  });

  it('is a quarter turn for the ordinary steps', () => {
    expect(rotationDelta(0, 90)).toBe(90);
    expect(rotationDelta(90, 180)).toBe(90);
    expect(rotationDelta(180, 90)).toBe(-90);
  });

  it('is 180 either way — there is no shorter half turn', () => {
    expect(Math.abs(rotationDelta(0, 180))).toBe(180);
    expect(Math.abs(rotationDelta(90, 270))).toBe(180);
  });

  it('is zero when nothing changed', () => {
    expect(rotationDelta(90, 90)).toBe(0);
  });
});

describe('turnScale', () => {
  it('lands a quarter-turned box exactly on the target, with no stretch', () => {
    // A 300x450 portrait box turned 90 presents as 450x300; the target
    // landscape box is 360x240. One number maps one onto the other.
    const from = { width: 300, height: 450 };
    const to = { width: 360, height: 240 };
    const s = turnScale(from, to, 90);
    expect(s).toBeCloseTo(360 / 450);
    // The same number on the other axis — which is what "no stretch" means.
    expect(from.width * s).toBeCloseTo(to.height);
  });

  it('is the same for a left turn as a right turn', () => {
    const from = { width: 300, height: 450 };
    const to = { width: 360, height: 240 };
    expect(turnScale(from, to, -90)).toBe(turnScale(from, to, 90));
  });

  it('is 1 for a half turn — no dimension changes', () => {
    const box = { width: 300, height: 450 };
    expect(turnScale(box, box, 180)).toBe(1);
  });

  it('is 1 rather than Infinity before the box has been measured', () => {
    expect(turnScale({ width: 0, height: 0 }, { width: 10, height: 10 }, 90)).toBe(1);
  });
});

describe('unrotatedSource / rotatedSource', () => {
  it('round-trips, which is the whole reason both exist', () => {
    const asGiven = { width: 450, height: 300 }; // already swapped for 90
    const base = unrotatedSource(asGiven.width, asGiven.height, 90);
    expect(base).toEqual({ width: 300, height: 450 });
    expect(rotatedSource(base, 90)).toEqual(asGiven);
  });

  it('leaves an upright source alone', () => {
    expect(unrotatedSource(300, 450, 0)).toEqual({ width: 300, height: 450 });
    expect(rotatedSource({ width: 300, height: 450 }, 180)).toEqual({ width: 300, height: 450 });
  });
});

describe('the turn lands where the commit puts it', () => {
  // The invariant the whole thing rests on: the size on screen at the END of
  // the turn must equal the size on screen right AFTER the layout commits.
  // Break it and the photo turns smoothly and then jumps a size, which is
  // exactly how it was reported — "it rotates then snaps to the size".
  //
  // It broke because the turn was measured between LAYOUT boxes while the
  // stage draws layout x morph, and with the Adjust sheet open the two
  // orientations get different morphs: a portrait box is clamped by the
  // reduced height, the landscape box it turns into is not.
  const MAX_WIDTH = 373;
  const RENDER_MAX_HEIGHT = 700; // the resting height, what layout is sized to
  const SHEET_MAX_HEIGHT = 380; // with the 336pt Adjust sheet open

  function turnedSize(portrait: { width: number; height: number }) {
    const landscape = { width: portrait.height, height: portrait.width };

    const fromBox = computeStageBox(portrait.width, portrait.height, MAX_WIDTH, RENDER_MAX_HEIGHT);
    const toBox = computeStageBox(landscape.width, landscape.height, MAX_WIDTH, RENDER_MAX_HEIGHT);
    const fromMorph = fitMorph(
      fromBox,
      computeStageBox(portrait.width, portrait.height, MAX_WIDTH, SHEET_MAX_HEIGHT)
    );
    const toMorph = fitMorph(
      toBox,
      computeStageBox(landscape.width, landscape.height, MAX_WIDTH, SHEET_MAX_HEIGHT)
    );

    const from = visibleSize(fromBox, fromMorph);
    const to = visibleSize(toBox, toMorph);
    const s = turnScale(from, to, 90);

    return {
      // At the end of the turn the box is still the OLD one, drawn at the
      // old morph, turned and scaled by `s`. Turned, its width is its height.
      endOfTurn: { width: from.height * s, height: from.width * s },
      afterCommit: to,
      fromMorph,
      toMorph,
    };
  }

  it('the two morphs really do differ — otherwise this test proves nothing', () => {
    const { fromMorph, toMorph } = turnedSize({ width: 900, height: 1350 });
    expect(fromMorph).toBeLessThan(1);
    expect(toMorph).toBe(1);
  });

  it('ends the turn at exactly the size the commit will draw', () => {
    const { endOfTurn, afterCommit } = turnedSize({ width: 900, height: 1350 });
    expect(endOfTurn.width).toBeCloseTo(afterCommit.width, 4);
    expect(endOfTurn.height).toBeCloseTo(afterCommit.height, 4);
  });

  it('holds for a landscape source too, where the clamping is the other way round', () => {
    const { endOfTurn, afterCommit } = turnedSize({ width: 4032, height: 3024 });
    expect(endOfTurn.width).toBeCloseTo(afterCommit.width, 4);
    expect(endOfTurn.height).toBeCloseTo(afterCommit.height, 4);
  });

  it('would NOT hold if the turn were measured between layout boxes', () => {
    // The bug, pinned. Left in so the reason for `visibleSize` is not lost.
    const portrait = { width: 900, height: 1350 };
    const landscape = { width: 1350, height: 900 };
    const fromBox = computeStageBox(portrait.width, portrait.height, MAX_WIDTH, RENDER_MAX_HEIGHT);
    const toBox = computeStageBox(landscape.width, landscape.height, MAX_WIDTH, RENDER_MAX_HEIGHT);
    const naive = turnScale(fromBox, toBox, 90);

    const { afterCommit, fromMorph } = turnedSize(portrait);
    const endOfTurnNaive = fromBox.height * fromMorph * naive;
    expect(endOfTurnNaive).not.toBeCloseTo(afterCommit.width, 1);
  });
});

describe('quarterFitScale', () => {
  // The stage's real numbers: the layout box is the UNROTATED photo and
  // never changes, so this is the only thing that makes a turned photo the
  // right size on screen. If it is off, the photo lands wrong and — unlike
  // the old commit-at-the-end model — nothing later corrects it.
  const MAX_W = 374;
  const RENDER_MAX_H = 520;

  const fitted = (source: { width: number; height: number }, quarter: 0 | 90 | 180 | 270) => {
    const base = computeStageBox(source.width, source.height, MAX_W, RENDER_MAX_H);
    const shown = rotatedSource(source, quarter);
    const display = computeStageBox(shown.width, shown.height, MAX_W, RENDER_MAX_H);
    return { base, display, scale: quarterFitScale(base, display, quarter) };
  };

  it('lands a turned portrait photo exactly on the box it is presented at', () => {
    const { base, display, scale } = fitted({ width: 3024, height: 4032 }, 90);
    // Turned, the laid-out box presents height-as-width.
    expect(base.height * scale).toBeCloseTo(display.width, 4);
    expect(base.width * scale).toBeCloseTo(display.height, 4);
  });

  it('lands a turned landscape photo too, where the clamping is the other way round', () => {
    const { base, display, scale } = fitted({ width: 4032, height: 3024 }, 270);
    expect(base.height * scale).toBeCloseTo(display.width, 4);
    expect(base.width * scale).toBeCloseTo(display.height, 4);
  });

  it('is exactly 1 for the turns that change no dimension', () => {
    expect(fitted({ width: 3024, height: 4032 }, 0).scale).toBeCloseTo(1, 6);
    expect(fitted({ width: 3024, height: 4032 }, 180).scale).toBeCloseTo(1, 6);
  });

  it('is uniform — the aspect survives the turn', () => {
    const { base, display, scale } = fitted({ width: 1200, height: 1600 }, 90);
    expect((base.height * scale) / (base.width * scale)).toBeCloseTo(display.width / display.height, 4);
  });

  it('does not divide by zero on a degenerate box', () => {
    expect(quarterFitScale({ width: 0, height: 0 }, { width: 10, height: 10 }, 90)).toBe(1);
  });
});
