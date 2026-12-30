import {
  clampPan,
  computeFrame,
  coverScale,
  displayedRectToFrame,
  displayedRectToSource,
  frameToDisplayedRect,
  isFullFrame,
  maxPan,
  pinchAnchoredPan,
  sourceRectToDisplayed,
} from '../cropGeometry';
import type { NormalisedRect } from '../../domain/types';

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
const closeRect = (a: NormalisedRect, b: NormalisedRect) => {
  close(a.x, b.x);
  close(a.y, b.y);
  close(a.width, b.width);
  close(a.height, b.height);
};

describe('computeFrame', () => {
  it('fits the widest box of the asked-for ratio inside the space', () => {
    expect(computeFrame({ width: 300, height: 600 }, 1, 1.5)).toEqual({ width: 300, height: 300 });
    // 16:9 into a tall space is width-bound; 9:16 into it is height-bound.
    expect(computeFrame({ width: 360, height: 600 }, 16 / 9, 1.5)).toEqual({ width: 360, height: 202.5 });
    expect(computeFrame({ width: 360, height: 600 }, 9 / 16, 1.5)).toEqual({ width: 337.5, height: 600 });
  });

  it('falls back to the photo\'s own aspect for Original', () => {
    expect(computeFrame({ width: 300, height: 600 }, null, 0.5)).toEqual({ width: 300, height: 600 });
  });
});

describe('coverScale', () => {
  it('covers the frame rather than fitting inside it — a crop frame never shows bars', () => {
    // A 4:3 photo in a square frame: the short axis decides.
    close(coverScale({ width: 400, height: 300 }, { width: 300, height: 300 }), 1);
    close(coverScale({ width: 4000, height: 3000 }, { width: 300, height: 300 }), 0.1);
  });
});

describe('maxPan / clampPan', () => {
  it('allows exactly the overhang, and nothing on an axis with none', () => {
    expect(maxPan({ width: 400, height: 300 }, { width: 300, height: 300 })).toEqual({ x: 50, y: 0 });
    expect(clampPan(999, 999, { width: 400, height: 300 }, { width: 300, height: 300 })).toEqual({ x: 50, y: 0 });
    expect(clampPan(-999, -999, { width: 400, height: 300 }, { width: 300, height: 300 })).toEqual({
      x: -50,
      y: -0,
    });
  });
});

describe('frameToDisplayedRect', () => {
  const displayed = { width: 400, height: 300 };
  const frame = { width: 300, height: 300 };
  const drawnScale = coverScale(displayed, frame); // 1

  it('is the centred square of a landscape photo when nothing has moved', () => {
    closeRect(frameToDisplayedRect({ displayed, frame, drawnScale, translateX: 0, translateY: 0 }), {
      x: 0.125,
      y: 0,
      width: 0.75,
      height: 1,
    });
  });

  it('dragging the photo right selects further LEFT in it', () => {
    const rect = frameToDisplayedRect({ displayed, frame, drawnScale, translateX: 50, translateY: 0 });
    closeRect(rect, { x: 0, y: 0, width: 0.75, height: 1 });
  });

  it('zooming in narrows the window around the same centre', () => {
    const rect = frameToDisplayedRect({ displayed, frame, drawnScale: 2, translateX: 0, translateY: 0 });
    closeRect(rect, { x: 0.3125, y: 0.25, width: 0.375, height: 0.5 });
    // Still centred on the photo's middle, on both axes.
    close(rect.x + rect.width / 2, 0.5);
    close(rect.y + rect.height / 2, 0.5);
  });

  it('never returns a window that reaches outside the photo', () => {
    const rect = frameToDisplayedRect({ displayed, frame, drawnScale, translateX: 10_000, translateY: 10_000 });
    expect(rect.x).toBeGreaterThanOrEqual(0);
    expect(rect.y).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(1);
    expect(rect.y + rect.height).toBeLessThanOrEqual(1);
  });
});

describe('displayedRectToFrame', () => {
  it('round-trips with frameToDisplayedRect — reopening crop restores the gesture', () => {
    const displayed = { width: 400, height: 300 };
    const frame = { width: 300, height: 300 };
    const original = { displayed, frame, drawnScale: 1.6, translateX: 37, translateY: -22 };
    const rect = frameToDisplayedRect(original);

    const restored = displayedRectToFrame(rect, displayed, frame);
    close(restored.drawnScale, original.drawnScale);
    close(restored.translateX, original.translateX);
    close(restored.translateY, original.translateY);
  });
});

describe('displayedRectToSource', () => {
  const topLeftQuarter: NormalisedRect = { x: 0, y: 0, width: 0.5, height: 0.5 };

  it('is a no-op on an untouched photo', () => {
    closeRect(displayedRectToSource(topLeftQuarter, 0, false, false), topLeftQuarter);
  });

  it('undoes a quarter turn, swapping the axes', () => {
    // Turned 90° clockwise, the displayed top-left came from the source's
    // BOTTOM-left — so the stored rect sits at the bottom of the source.
    closeRect(displayedRectToSource(topLeftQuarter, 90, false, false), {
      x: 0,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    });
    // And at 270° it came from the top-right.
    closeRect(displayedRectToSource(topLeftQuarter, 270, false, false), {
      x: 0.5,
      y: 0,
      width: 0.5,
      height: 0.5,
    });
  });

  it('undoes a half turn', () => {
    closeRect(displayedRectToSource(topLeftQuarter, 180, false, false), {
      x: 0.5,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    });
  });

  it('undoes a mirror', () => {
    closeRect(displayedRectToSource(topLeftQuarter, 0, true, false), {
      x: 0.5,
      y: 0,
      width: 0.5,
      height: 0.5,
    });
    closeRect(displayedRectToSource(topLeftQuarter, 0, false, true), {
      x: 0,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    });
  });

  it('undoes the turn BEFORE the mirror — the order that only shows up on a quarter turn', () => {
    const turnedAndMirrored = displayedRectToSource(topLeftQuarter, 90, true, false);
    // Un-rotate 90 gives {0, 0.5, .5, .5}; un-flipping H then moves x.
    closeRect(turnedAndMirrored, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
    // Mirroring first and turning second would land somewhere else entirely.
    expect(turnedAndMirrored).not.toEqual(displayedRectToSource(topLeftQuarter, 90, false, false));
  });

  it('round-trips through sourceRectToDisplayed for every orientation', () => {
    const rect: NormalisedRect = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
    for (const rotate of [0, 90, 180, 270] as const) {
      for (const flipH of [false, true]) {
        for (const flipV of [false, true]) {
          const source = displayedRectToSource(rect, rotate, flipH, flipV);
          closeRect(sourceRectToDisplayed(source, rotate, flipH, flipV), rect);
        }
      }
    }
  });
});

describe('isFullFrame', () => {
  it('recognises a window that selects everything, including one dragged there by hand', () => {
    expect(isFullFrame({ x: 0, y: 0, width: 1, height: 1 })).toBe(true);
    expect(isFullFrame({ x: 0.0004, y: 0, width: 0.9996, height: 1 })).toBe(true);
    expect(isFullFrame({ x: 0.1, y: 0, width: 0.9, height: 1 })).toBe(false);
  });
});

describe('pinchAnchoredPan', () => {
  /** Where a given photo point lands on screen, relative to the stage centre:
   *  the photo's centre is at the pan offset, and the point is `scale` times
   *  its own offset from that centre. */
  const onScreen = (photoOffset: number, pan: number, scale: number) => pan + photoOffset * scale;

  it('keeps the point under the fingers under the fingers', () => {
    const focal = 80; // 80px right of the stage centre
    const pan = -30;
    const scale = 1.5;
    // The photo point currently sitting under the focal.
    const photoPoint = (focal - pan) / scale;

    for (const ratio of [0.4, 0.9, 1, 2.2, 5]) {
      const next = pinchAnchoredPan(focal, focal, pan, pan, ratio);
      expect(onScreen(photoPoint, next.x, scale * ratio)).toBeCloseTo(focal, 6);
    }
  });

  it('leaves the pan alone when the scale does not change', () => {
    expect(pinchAnchoredPan(120, -60, 14, -3, 1)).toEqual({ x: 14, y: -3 });
  });

  it('is a plain scaling of the pan when the fingers are on the stage centre', () => {
    // f = 0 collapses t' = f - (f - t)·r to t' = t·r.
    expect(pinchAnchoredPan(0, 0, 10, -20, 2)).toEqual({ x: 20, y: -40 });
  });

  it('moves the photo the OTHER way from the focal as you zoom in — the part that looks wrong if inverted', () => {
    // Fingers right of centre, zooming in: the photo has to travel left to
    // keep what is under them in place.
    const next = pinchAnchoredPan(100, 0, 0, 0, 2);
    expect(next.x).toBeLessThan(0);
  });
});
