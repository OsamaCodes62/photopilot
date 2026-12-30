import { clampPanOffset, computeMaxPanOffset, computeStageBox, screenDeltaToCardSpace } from '../stageGeometry';

describe('computeStageBox', () => {
  it('uses the source aspect exactly when it is already within [3/4, 3/2]', () => {
    // 4:5 portrait, aspect = 0.8 — inside [0.75, 1.5].
    const box = computeStageBox(1600, 2000, 400, 800);
    expect(box.width / box.height).toBeCloseTo(1600 / 2000);
    expect(box.width).toBeLessThanOrEqual(400);
    expect(box.height).toBeLessThanOrEqual(800);
  });

  it('leaves a 2:3 portrait — the commonest phone aspect — alone, rather than letterboxing it into a 3:4 box', () => {
    const box = computeStageBox(2, 3, 382, 573);
    expect(box.width / box.height).toBeCloseTo(2 / 3);
    // No side bars: the box IS the photo's shape.
    expect(box.width).toBeCloseTo(382);
  });

  it('passes a 9:16 source straight through — it is exactly the minimum, not past it', () => {
    const box = computeStageBox(1080, 1920, 300, 400);
    expect(box.width / box.height).toBeCloseTo(9 / 16);
  });

  it('passes a 16:9 source straight through — exactly the maximum', () => {
    const box = computeStageBox(1920, 1080, 400, 400);
    expect(box.width / box.height).toBeCloseTo(16 / 9);
  });

  it('still clamps the extremes the rule exists for — a panorama down to 16/9', () => {
    const box = computeStageBox(4000, 1000, 400, 400); // 4:1
    expect(box.width / box.height).toBeCloseTo(16 / 9);
  });

  it('still clamps the extremes the rule exists for — a screenshot strip up to 9/16', () => {
    const box = computeStageBox(1000, 4000, 400, 400); // 1:4
    expect(box.width / box.height).toBeCloseTo(9 / 16);
  });

  it('always fits within the available box', () => {
    const box = computeStageBox(4032, 3024, 320, 900); // 4:3 landscape in a tall, narrow available box
    expect(box.width).toBeLessThanOrEqual(320);
    expect(box.height).toBeLessThanOrEqual(900);
  });
});

describe('computeMaxPanOffset', () => {
  it('returns 0 for scale <= 1', () => {
    expect(computeMaxPanOffset(300, 400, 1)).toEqual({ maxPanX: 0, maxPanY: 0 });
    expect(computeMaxPanOffset(300, 400, 0.5)).toEqual({ maxPanX: 0, maxPanY: 0 });
  });

  it('computes overflow symmetrically for scale > 1', () => {
    // scale = 2 on 300x400: width grows by 300 (150 each side), height by 400 (200 each side)
    const bounds2x = computeMaxPanOffset(300, 400, 2);
    expect(bounds2x.maxPanX).toBe(150);
    expect(bounds2x.maxPanY).toBe(200);

    // scale = 3 on 300x400: width grows by 600 (300 each side), height by 800 (400 each side)
    const bounds3x = computeMaxPanOffset(300, 400, 3);
    expect(bounds3x.maxPanX).toBe(300);
    expect(bounds3x.maxPanY).toBe(400);
  });
});

describe('clampPanOffset', () => {
  it('clamps translation to 0 when scale <= 1', () => {
    expect(clampPanOffset(50, -50, 300, 400, 1)).toEqual({ x: 0, y: 0 });
    expect(clampPanOffset(-100, 100, 300, 400, 0.8)).toEqual({ x: 0, y: 0 });
  });

  it('allows translations within the maxPan bounds', () => {
    // at scale = 2, maxPanX = 150, maxPanY = 200
    expect(clampPanOffset(50, -100, 300, 400, 2)).toEqual({ x: 50, y: -100 });
    expect(clampPanOffset(-150, 200, 300, 400, 2)).toEqual({ x: -150, y: 200 });
  });

  it('clamps translations that exceed the maxPan bounds', () => {
    // at scale = 2, maxPanX = 150, maxPanY = 200
    expect(clampPanOffset(300, -300, 300, 400, 2)).toEqual({ x: 150, y: -200 });
    expect(clampPanOffset(-500, 500, 300, 400, 2)).toEqual({ x: -150, y: 200 });
  });
});

describe('screenDeltaToCardSpace', () => {
  const QUARTER = Math.PI / 2;

  /** What the card actually does with the offset this returns: turn it, then
   *  scale it. If composing the two gets back to the finger's own delta, the
   *  photo tracks the finger — which is the only property that matters. */
  function backToScreen(local: { x: number; y: number }, angleRad: number, scale: number) {
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    return {
      x: (local.x * cos - local.y * sin) * scale,
      y: (local.x * sin + local.y * cos) * scale,
    };
  }

  it('is the identity on an unturned, unscaled card', () => {
    expect(screenDeltaToCardSpace(10, -4, 0, 1)).toEqual({ x: 10, y: -4 });
  });

  it('round-trips to the finger\'s own delta at every quarter', () => {
    for (const angle of [0, QUARTER, Math.PI, 3 * QUARTER]) {
      for (const scale of [1, 0.75, 1.4]) {
        const back = backToScreen(screenDeltaToCardSpace(23, -11, angle, scale), angle, scale);
        expect(back.x).toBeCloseTo(23, 6);
        expect(back.y).toBeCloseTo(-11, 6);
      }
    }
  });

  it('sends a vertical drag to the card\'s horizontal axis at 90° — and the other way at 270°', () => {
    // Dragging UP the screen is negative Y. On a card turned 90° clockwise,
    // the offset that produces that has to run along the card's own -X.
    const up90 = screenDeltaToCardSpace(0, -10, QUARTER, 1);
    expect(up90.x).toBeCloseTo(-10, 6);
    expect(up90.y).toBeCloseTo(0, 6);

    const up270 = screenDeltaToCardSpace(0, -10, 3 * QUARTER, 1);
    expect(up270.x).toBeCloseTo(10, 6);
    expect(up270.y).toBeCloseTo(0, 6);
  });

  it('reverses both axes on a half turn', () => {
    const half = screenDeltaToCardSpace(8, 5, Math.PI, 1);
    expect(half.x).toBeCloseTo(-8, 6);
    expect(half.y).toBeCloseTo(-5, 6);
  });

  it('divides by the fit scale, so the photo moves with the finger and not faster', () => {
    expect(screenDeltaToCardSpace(10, 0, 0, 2)).toEqual({ x: 5, y: 0 });
  });

  it('treats a zero or negative scale as 1 rather than dividing by it', () => {
    expect(screenDeltaToCardSpace(10, 0, 0, 0)).toEqual({ x: 10, y: 0 });
    expect(Number.isFinite(screenDeltaToCardSpace(10, 0, 0, -3).x)).toBe(true);
  });
});
