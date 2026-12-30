import {
  DRAG_COMMIT_THRESHOLD,
  NEAR_THRESHOLD,
  clampPct,
  clampToRange,
  effectiveCompare,
  isNearDivider,
  presentedExtent,
  shouldCommitDrag,
  tapSnapTarget,
  visiblePctRange,
} from '../beforeAfterGeometry';

// This is the axis convention plan/05-milestone-1.md Step 16 calls out as
// "the easiest thing here to get backwards, with no test to catch it" — so
// it gets one. cmp is the LEFT EDGE OF THE AFTER PANE: 0 fully after, 100
// fully before.
describe('effectiveCompare', () => {
  it('cmp=0 is fully after, cmp=100 is fully before', () => {
    expect(effectiveCompare(false, 0)).toBe(0);
    expect(effectiveCompare(false, 100)).toBe(100);
  });

  it('peek forces the effective value to 100 (full before) without touching cmp', () => {
    expect(effectiveCompare(true, 17)).toBe(100);
  });

  it('peek forces the effective value to a custom maxValue instead, when given one', () => {
    // Pillarboxed image: peeking should reveal up to the photo's own edge
    // (visiblePctRange's max), not the literal canvas edge.
    expect(effectiveCompare(true, 17, 72.22)).toBeCloseTo(72.22, 1);
    expect(effectiveCompare(false, 17, 72.22)).toBe(17); // maxValue is ignored unless peeking
  });
});

describe('clampPct', () => {
  it('clamps to [0, 100]', () => {
    expect(clampPct(-10)).toBe(0);
    expect(clampPct(110)).toBe(100);
    expect(clampPct(52)).toBe(52);
  });
});

describe('isNearDivider / shouldCommitDrag', () => {
  it('grabbing within NEAR_THRESHOLD of the divider is "near"', () => {
    expect(isNearDivider(52 + NEAR_THRESHOLD - 1, 52)).toBe(true);
    expect(isNearDivider(52 + NEAR_THRESHOLD, 52)).toBe(false);
  });

  it('grabbing 8% from the divider (near) commits the drag immediately', () => {
    expect(shouldCommitDrag(isNearDivider(60, 52), 60, 60)).toBe(true);
  });

  it('grabbing 10% away (not near) does not commit until moved past DRAG_COMMIT_THRESHOLD', () => {
    const startPct = 62; // 10% from cmp=52 — outside NEAR_THRESHOLD (9)
    const near = isNearDivider(startPct, 52);
    expect(near).toBe(false);

    expect(shouldCommitDrag(near, startPct, startPct)).toBe(false); // no movement yet
    expect(shouldCommitDrag(near, startPct + DRAG_COMMIT_THRESHOLD, startPct)).toBe(false); // exactly at the threshold
    expect(shouldCommitDrag(near, startPct + DRAG_COMMIT_THRESHOLD + 1, startPct)).toBe(true); // past it
  });
});

describe('tapSnapTarget', () => {
  it('snaps to fully-after (0) when the divider is currently past the midpoint toward before', () => {
    expect(tapSnapTarget(51)).toBe(0);
  });

  it('snaps to fully-before (100) when the divider is at or before the midpoint', () => {
    expect(tapSnapTarget(50)).toBe(100);
    expect(tapSnapTarget(10)).toBe(100);
  });
});

describe('clampToRange', () => {
  it('clamps to an arbitrary [min, max], not just [0, 100]', () => {
    expect(clampToRange(5, 27.78, 72.22)).toBe(27.78);
    expect(clampToRange(90, 27.78, 72.22)).toBe(72.22);
    expect(clampToRange(50, 27.78, 72.22)).toBe(50);
  });
});

describe('visiblePctRange', () => {
  const base = { width: 300, height: 400, rotate: 0 as const, crop: null };

  it('is the full [0, 100] range before either image has decoded', () => {
    expect(visiblePctRange({ ...base, imageWidth: 0, imageHeight: 0 })).toEqual({ min: 0, max: 100 });
  });

  it('is the full range when the (cropped) image aspect already matches the box — no letterbox', () => {
    // box is 300x400 (aspect 0.75); a 300x400 source fills it exactly.
    const { min, max } = visiblePctRange({ ...base, imageWidth: 300, imageHeight: 400 });
    expect(min).toBeCloseTo(0);
    expect(max).toBeCloseTo(100);
  });

  it('narrows to the pillarboxed region when the source is narrower than the (clamped) box', () => {
    // source aspect 1/3 renders at 400*1/3 = 133.33 wide inside the 300-wide box —
    // margins of (300-133.33)/2 = 83.33px each side, 27.78% of the 300px width.
    // This is what the bar has to clamp to: drag past it and the knob is
    // over bare stage background rather than photo.
    const { min, max } = visiblePctRange({ ...base, imageWidth: 100, imageHeight: 300 });
    expect(min).toBeCloseTo(27.78, 1);
    expect(max).toBeCloseTo(72.22, 1);
  });

  it('ignores a mismatch that only letterboxes top/bottom — the bar only cares about its own (horizontal) axis', () => {
    // source aspect 2 (wide) renders at full 300 width, short on height — no
    // horizontal margin at all regardless of the vertical letterbox.
    const { min, max } = visiblePctRange({ ...base, imageWidth: 600, imageHeight: 300 });
    expect(min).toBeCloseTo(0);
    expect(max).toBeCloseTo(100);
  });

  it('swaps axes for a 90°/270° rotation — a very wide source becomes a pillarboxed vertical strip', () => {
    // Screen is 300x400 portrait, rotate=90 -> the photo's own (pre-rotation)
    // box is 400x300 landscape. A 6:1 panorama fit-contained into that
    // renders as a thin 400x66.67 strip (contain constrains by the local
    // width) — rotating that strip 90° turns its top/bottom local margins
    // into left/right screen margins: a real "rotate a panorama" pillarbox,
    // not just a formula artifact.
    const { min, max } = visiblePctRange({
      width: 300,
      height: 400,
      rotate: 90,
      crop: null,
      imageWidth: 600,
      imageHeight: 100,
    });
    expect(min).toBeCloseTo(38.89, 1);
    expect(max).toBeCloseTo(61.11, 1);
  });

  it('still pillarboxes with a crop active — keeping the full width does not by itself guarantee no margin', () => {
    // A 300x1000 (very tall, 0.3 aspect) source, cropped to its center 60%
    // of height (a "landscape"-style crop keeping full width): the crop
    // window's own aspect is 300/(1000*0.6)=0.5, still far narrower than the
    // 1.5-aspect box, so the bar still needs clamping even though this
    // crop's width fraction is 1 (see domain/cropPresets.ts's presets).
    const { min, max } = visiblePctRange({
      width: 300,
      height: 200,
      rotate: 0,
      crop: { x: 0, y: 0.2, width: 1, height: 0.6 },
      imageWidth: 300,
      imageHeight: 1000,
    });
    expect(min).toBeCloseTo(33.33, 1);
    expect(max).toBeCloseTo(66.67, 1);
  });
});

describe('visiblePctRange with an off-centre crop', () => {
  // A pillarboxing setup: the box is 300x400 and the source is a narrow
  // 100x300, so the rendered image is a vertical strip with stage showing on
  // both sides. With the crop pushed fully to one side of the source, those
  // two bars are NOT the same width — which is the whole case the old
  // centred-crop shortcut could not express.
  const narrow = { width: 300, height: 400, imageWidth: 100, imageHeight: 300 };

  it('is asymmetric — the two margins differ once the crop is off-centre', () => {
    const left = visiblePctRange({
      ...narrow,
      rotate: 0,
      crop: { x: 0, y: 0, width: 0.6, height: 1 },
    });
    expect(left.min).not.toBeCloseTo(100 - left.max, 1);
  });

  it('mirrors when the photo is flipped, rather than ignoring the flip', () => {
    const crop = { x: 0, y: 0, width: 0.6, height: 1 };
    const plain = visiblePctRange({ ...narrow, rotate: 0, crop });
    const flipped = visiblePctRange({ ...narrow, rotate: 0, crop, flipH: true });
    expect(flipped.min).toBeCloseTo(100 - plain.max, 5);
    expect(flipped.max).toBeCloseTo(100 - plain.min, 5);
  });

  it('a flip on the OTHER axis changes nothing at 0° — only the screen-horizontal one counts', () => {
    const crop = { x: 0, y: 0, width: 0.6, height: 1 };
    expect(visiblePctRange({ ...narrow, rotate: 0, crop, flipV: true })).toEqual(
      visiblePctRange({ ...narrow, rotate: 0, crop })
    );
  });

  it('90° and 270° run the same interval in opposite directions', () => {
    const crop = { x: 0, y: 0.1, width: 1, height: 0.5 };
    const at90 = visiblePctRange({ ...narrow, rotate: 90, crop });
    const at270 = visiblePctRange({ ...narrow, rotate: 270, crop });
    expect(at90.min).toBeCloseTo(100 - at270.max, 5);
    expect(at90.max).toBeCloseTo(100 - at270.min, 5);
  });

  it('still agrees with the old symmetric answer whenever the crop IS centred', () => {
    // cropPresets.ts's centeredCropRect output, the only shape that existed
    // before CropScreen — this is the regression guard on the rewrite.
    const centred = { x: 0.2, y: 0, width: 0.6, height: 1 };
    const { min, max } = visiblePctRange({ ...narrow, rotate: 0, crop: centred });
    expect(min).toBeCloseTo(100 - max, 5);
  });

  it('never returns an inverted range, even for a crop that selects no image at all', () => {
    const { min, max } = visiblePctRange({
      ...narrow,
      rotate: 0,
      crop: { x: 0.98, y: 0, width: 0.02, height: 1 },
    });
    expect(max).toBeGreaterThanOrEqual(min);
  });
});

describe('presentedExtent', () => {
  // The photo card is laid out UNROTATED and turned by a transform, so this
  // is the only thing that knows where its edges actually are on screen —
  // and therefore where the divider, the knob and the tags go.
  const W = 300;
  const H = 400;

  it('is the card itself when nothing is turned', () => {
    const { width, height } = presentedExtent(W, H, 0, 1);
    expect(width).toBeCloseTo(W, 6);
    expect(height).toBeCloseTo(H, 6);
  });

  it('transposes on a quarter turn, and carries the fit scale with it', () => {
    const scale = 0.7;
    const { width, height } = presentedExtent(W, H, Math.PI / 2, scale);
    expect(width).toBeCloseTo(H * scale, 4);
    expect(height).toBeCloseTo(W * scale, 4);
  });

  it('is the same for every quarter that presents the same way', () => {
    const half = presentedExtent(W, H, Math.PI, 1);
    expect(half.width).toBeCloseTo(W, 4);
    expect(half.height).toBeCloseTo(H, 4);
    const three = presentedExtent(W, H, (3 * Math.PI) / 2, 1);
    expect(three.width).toBeCloseTo(H, 4);
    expect(three.height).toBeCloseTo(W, 4);
  });

  it('bulges mid-turn — the bounding box of a tilted card is bigger than either resting size', () => {
    const { width, height } = presentedExtent(W, H, Math.PI / 4, 1);
    const diagonal = (W + H) * Math.SQRT1_2;
    expect(width).toBeCloseTo(diagonal, 4);
    expect(height).toBeCloseTo(diagonal, 4);
    expect(width).toBeGreaterThan(H);
  });

  it('is unsigned — turning left presents the same rectangle as turning right', () => {
    const left = presentedExtent(W, H, -Math.PI / 2, 1);
    const right = presentedExtent(W, H, Math.PI / 2, 1);
    expect(left.width).toBeCloseTo(right.width, 6);
    expect(left.height).toBeCloseTo(right.height, 6);
  });
});
