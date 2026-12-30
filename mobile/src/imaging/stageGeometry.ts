// mobile/src/imaging/stageGeometry.ts
//
// ADR-003 §C3: box aspect = source aspect clamped to [3/4, 3/2], contain
// inside it. Still flagged there as a genuine decision needing design
// sign-off, not fully settled — this is the recommended default, built
// against because it's the best currently-available guidance, not because
// it's final.
//
// Computed explicitly rather than left to a style: Yoga's own
// aspect-ratio-on-a-height:100% caveat means a fixed `aspectRatio` will not
// re-solve the width down under `maxWidth` (see
// plan/05-milestone-1.md Step 19's own note on this).
import { stage } from '../design/layout';

export interface StageBox {
  width: number;
  height: number;
}

export interface PanBounds {
  maxPanX: number;
  maxPanY: number;
}

export function computeMaxPanOffset(
  contentWidth: number,
  contentHeight: number,
  scale: number
): PanBounds {
  'worklet';
  const s = Math.max(1, scale);
  return {
    maxPanX: Math.max(0, (contentWidth * (s - 1)) / 2),
    maxPanY: Math.max(0, (contentHeight * (s - 1)) / 2),
  };
}

export function clampPanOffset(
  x: number,
  y: number,
  contentWidth: number,
  contentHeight: number,
  scale: number
): { x: number; y: number } {
  'worklet';
  const { maxPanX, maxPanY } = computeMaxPanOffset(contentWidth, contentHeight, scale);
  const clampedX = maxPanX === 0 ? 0 : Math.min(Math.max(x, -maxPanX), maxPanX);
  const clampedY = maxPanY === 0 ? 0 : Math.min(Math.max(y, -maxPanY), maxPanY);
  return {
    x: clampedX === 0 ? 0 : clampedX,
    y: clampedY === 0 ? 0 : clampedY,
  };
}

export function computeStageBox(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number
): StageBox {
  const sourceAspect = sourceWidth / sourceHeight;
  const boxAspect = Math.min(Math.max(sourceAspect, stage.aspectClampMin), stage.aspectClampMax);

  let width = Math.min(maxWidth, maxHeight * boxAspect);
  let height = width / boxAspect;
  if (height > maxHeight) {
    height = maxHeight;
    width = height * boxAspect;
  }
  return { width, height };
}

/** A drag measured on the SCREEN, expressed in the card's own coordinates.
 *
 *  Both places that pan a zoomed photo — PhotoStage and BeforeAfterSlider —
 *  write their offset into a view that lives INSIDE the card's quarter turn,
 *  so a translate of (x, y) there reaches the screen as
 *  `turnScale · R(turn) · (x, y)`. To make the photo track the finger, the
 *  finger's screen delta has to come back through the inverse of that.
 *
 *  Feed it deltas built from `absoluteX`/`absoluteY`, never `translationX`/
 *  `translationY`. That is not a stylistic preference — the two platforms
 *  disagree about which space `translationX` is in, and the disagreement is
 *  invisible until a photo is both turned and zoomed:
 *
 *    - Android's GestureHandlerOrchestrator walks the ancestor chain and
 *      applies each view's INVERSE matrix to the MotionEvent before the
 *      handler reads it (`transformEventToViewCoords`), so `translationX` is
 *      already in the rotated view's space — un-rotating it again turns a
 *      vertical drag into a horizontal slide.
 *    - iOS asks UIKit for `translationInView:self.view.window`
 *      (RNPanHandler.m), which is the window — screen space — so the same
 *      code needs the un-rotation to be correct there.
 *
 *  `absoluteX`/`absoluteY` are window coordinates on both, and RNGH's own
 *  docs recommend them "in cases when the view attached to the handler can be
 *  transformed as an effect of the gesture". Deriving the delta from them
 *  makes this one function right on both platforms and independent of where
 *  the GestureDetector happens to sit in the tree — which is just as well,
 *  because the two call sites attach theirs on opposite sides of the turn. */
export function screenDeltaToCardSpace(
  dx: number,
  dy: number,
  angleRad: number,
  cardScale: number
): { x: number; y: number } {
  'worklet';
  const scale = cardScale > 0 ? cardScale : 1;
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  return {
    x: (dx * cos + dy * sin) / scale,
    y: (-dx * sin + dy * cos) / scale,
  };
}
