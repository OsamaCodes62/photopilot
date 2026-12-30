// mobile/src/imaging/BeforeAfterSlider.tsx
//
// Hard piece 1 (plan/05-milestone-1.md Step 16). PhotoLab's existing
// two-image comparison (src/ui/components/ImageCanvas.tsx:279-305) cannot
// hold 60fps: comparePosition arrives as a plain React prop written on every
// pointer move -> Zustand set -> full re-render -> colour-matrix rebuild.
// This rebuilds the same clip idiom on SharedValues instead: passing a
// SharedValue to ANY Skia prop re-records and repaints entirely on the UI
// thread, no React render, no JS hop — verified against the extracted
// @shopify/react-native-skia 2.2.12: lib/module/sksg/Container.native.js
// calls Rea.startMapper(...) whenever recorder.getSharedValues() is
// non-empty, guarded on HAS_REANIMATED_3 && nativeId !== -1.
//
// Axis convention — the easiest thing here to get backwards, with no test
// to catch it: `cmp` is the LEFT EDGE OF THE AFTER PANE. cmp=0 is fully
// after, cmp=100 is fully before. Peek sets the EFFECTIVE value to 100
// (full before/original) without touching `cmp`, so releasing the peek
// restores exactly where the drag left off. It got a test anyway: the
// gesture decision math (this axis convention, the near/commit thresholds,
// the tap-snap target) lives in beforeAfterGeometry.ts specifically so it's
// unit-testable — this file can't be mounted in Jest at all, because
// jest-expo's Skia mock has no loaded CanvasKit WASM and even
// Skia.XYWHRect is undefined without one. 60fps drag performance and the
// exact on-device thresholds are still a manual check, per Step 16's own
// acceptance clause.
//
// The BEFORE layer carries no filter at all — at V3 you are comparing V3
// against the raw import, not against V2. That is the design's own
// specified behaviour (only two images are ever decoded), not an oversight;
// the caller decides `beforeLabel` accordingly ("BEFORE" pre-V2, "ORIGINAL"
// from V2 on, since "BEFORE" implies "the previous step" once there's more
// than one edit).
//
// Not wired here: the sharpen filter from imaging/adjustFilter.ts. Its
// SkImageFilter isn't attachable through a declarative Skia child in this
// react-native-skia version (there is no <MatrixConvolution> component,
// only a raw Skia.ImageFilter.MakeMatrixConvolution() call) — attaching it
// would mean building a whole derived SkPaint object and passing it via the
// `paint` prop, unverified without a device. The color matrix (the part
// this component's own acceptance clause cares about) is fully wired.
//
// Pinch-to-zoom lives here, not in PhotoStage.tsx, specifically so it's one
// Gesture.Simultaneous() composition in one GestureDetector: RNGH does not
// automatically reconcile two SEPARATE GestureDetectors' recognizers across
// a component boundary (that needs an explicit .simultaneousWithExternalGesture
// ref-passing dance), so PhotoStage's own outer pinch — the one it still
// uses for the plain, not-yet-edited single-image view — is disabled
// whenever this component is mounted instead (its zoomEnabled is
// `!masking && !comparing`). `pan`'s `.maxPointers(1)` keeps a 2-finger
// pinch from also registering as a divider drag; the scale transform sits
// on a wrapper INSIDE the fixed-size gesture View, not on the View the
// GestureDetector is attached to, so `pan`'s `e.x` stays in the original
// (unscaled) 0..width coordinate frame the divider math already assumes —
// zoom changes what you see, never where a touch is measured.
//
// `dividerEnabled` (EditorScreen.tsx's compareOn, via PhotoStage.tsx) gates
// only the DRAGGABLE divider — the line, the knob, `pan` and `tap`. This
// component still mounts, and `hold` (long-press peek) still always works,
// the moment there's anything to compare (PhotoStage.tsx's `comparing`,
// straight off domain/selectors.ts's hasEdits) — peeking at the original
// was never meant to need a menu tap or a header icon first, only the
// PERSISTENT divider was. `cmp` snaps back to fully-after the instant
// `dividerEnabled` goes false, so turning the icon off always returns to
// the plain edited look rather than leaving the divider wherever it was
// dragged.
//
// The divider only ever shows at 1x zoom. Turning it ON always snaps any
// active pinch-zoom back to 1x first (the useEffect below), and if the user
// pinches back in again while it's on, `eff` forces the full original (no
// split) and the divider itself fades out (`dividerVisibleStyle`) rather
// than staying draggable over a now-meaningless zoomed-in crop — it
// reappears the instant they zoom back out.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityActionEvent, StyleSheet, View, ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import { Canvas, ColorMatrix, Group, Image as SkiaImage, Paint, Skia, useImage } from '@shopify/react-native-skia';
import type { SkImage } from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { colors, curve } from '../design';
import { shadow } from '../design/elevation';
import { stage } from '../design/layout';
import { AppText } from '../design/components/AppText';
import { CompareChevronIcon } from '../design/icons/compareChevron';
import type { NormalisedRect } from '../domain/types';
import { clampPanOffset, screenDeltaToCardSpace } from './stageGeometry';
import {
  clampPct,
  clampToRange,
  effectiveCompare,
  isNearDivider,
  presentedExtent,
  shouldCommitDrag,
  tapSnapTarget,
  visiblePctRange,
} from './beforeAfterGeometry';

const TAP_SNAP_DURATION = 220;
const TAG_FADE_BAND: [number, number] = [45, 55]; // % — where the corner-tag cross-fade happens
const MAX_ZOOM = 4; // matches PhotoStage.tsx's own pinch-zoom limit
const KNOB_RADIUS = 14; // half of styles.knob's 28px — see knobRenderX below
/** How far one screen-reader increment/decrement moves the divider, in the
 *  same 0-100 `cmp` percentage units the drag uses. 10 gives ten stops
 *  across the photo, which is enough to compare a region without turning
 *  the gesture-free path into a hundred swipes. */
const A11Y_COMPARE_STEP = 10;

interface BeforeAfterSliderProps {
  /** The card's LAYOUT box — the photo unrotated. Fixed for the life of the
   *  screen: a quarter turn is a transform on the card, never a resize of
   *  it (PhotoStage.tsx's geometry note has the whole argument). */
  width: number;
  height: number;
  /** The same card's box ON SCREEN at the current rotation. Everything that
   *  must not turn with the photo — the split band, the divider, the knob,
   *  both tags — is positioned against this, not against `width`/`height`. */
  displayWidth: number;
  displayHeight: number;
  beforeUri: string;
  afterUri: string;
  afterColorMatrix: SharedValue<number[]>;
  beforeLabel: string;
  afterLabel: string;
  initialCompare?: number; // 0-100, defaults to the prototype's 52
  /** Already-decoded images, when the caller has them. PhotoStage does —
   *  see the note at the decode below for why handing them over matters. */
  beforeImage?: SkImage | null;
  afterImage?: SkImage | null;
  rotate?: 0 | 90 | 180 | 270;
  /** The live quarter turn: angle in radians, and the uniform scale that
   *  fits the turned card back into the stage. Both panes ride these, and
   *  nothing else does. PhotoStage.tsx passes its own animated pair so a
   *  rotation plays out here on the UI thread; a caller with a photo that
   *  never turns mid-screen (ResultScreen.tsx) omits them and gets a static
   *  pair derived from `rotate`. */
  turn?: SharedValue<number>;
  turnScale?: SharedValue<number>;
  flipH?: boolean;
  flipV?: boolean;
  // Fractions of the (unrotated) source image, applied to BOTH panes before
  // flip/rotate — see PhotoStage.tsx's identical crop-as-zoom-and-pan math.
  crop?: NormalisedRect | null;
  // Gates the draggable divider itself (line, knob, pan, tap) — long-press
  // peek keeps working regardless. See this file's own header note.
  dividerEnabled: boolean;
}

export function BeforeAfterSlider({
  width,
  height,
  displayWidth,
  displayHeight,
  beforeUri,
  afterUri,
  afterColorMatrix,
  beforeLabel,
  afterLabel,
  initialCompare = 52,
  beforeImage,
  afterImage,
  rotate = 0,
  turn,
  turnScale,
  flipH = false,
  flipV = false,
  crop = null,
  dividerEnabled,
}: BeforeAfterSliderProps) {
  // Preloaded before the first drag frame — useImage resolves on the JS
  // thread and returns null first; the Canvas below renders at full size
  // regardless, so there is no layout blank-flash while these settle.
  // Decoded HERE only as a fallback. PhotoStage normally hands both images
  // down already decoded (`beforeImage`/`afterImage` props) precisely so
  // that mounting this component costs no decode: it mounts the moment the
  // first edit lands, and a pair of fresh decodes on that frame is the
  // difference between a seamless swap and the stage going black for a
  // second. useImage is called unconditionally either way — hooks cannot be
  // conditional — but with a null source it resolves to null immediately
  // and never touches the filesystem.
  const ownBeforeImage = useImage(beforeImage ? null : beforeUri);
  const ownAfterImage = useImage(afterImage ? null : afterUri);
  const resolvedBefore = beforeImage ?? ownBeforeImage;
  const resolvedAfter = afterImage ?? ownAfterImage;

  // No rotate swap and no inset: both panes are drawn the right way up,
  // filling the card, and the card is what turns.
  const imgW = width;
  const imgH = height;
  const imgX = 0;
  const imgY = 0;
  /** The turn, as this component sees it. A caller that animates rotations
   *  (PhotoStage) owns the pair and passes it in; one whose photo simply IS
   *  at some quarter (ResultScreen) gets a static pair standing in for it,
   *  so there is exactly one code path below either way. */
  const ownTurn = useSharedValue((rotate * Math.PI) / 180);
  const ownTurnScale = useSharedValue(
    rotate === 90 || rotate === 270 ? (height > 0 ? displayWidth / height : 1) : width > 0 ? displayWidth / width : 1
  );
  const turnV = turn ?? ownTurn;
  const turnScaleVal = turnScale ?? ownTurnScale;

  const fullW = crop ? imgW / crop.width : imgW;
  const fullH = crop ? imgH / crop.height : imgH;
  const fullX = crop ? imgX - crop.x * fullW : imgX;
  const fullY = crop ? imgY - crop.y * fullH : imgY;

  // The % range the divider is allowed to occupy — outside it there's no
  // image, only the stage's own background showing through fit="contain"'s
  // letterbox/pillarbox bars (beforeAfterGeometry.ts's own note has the
  // full derivation). Recomputed only when the box/crop/rotation change or
  // an image finishes decoding, same as the plain JS values (width, height,
  // ...) the gesture callbacks below already close over directly.
  const decodedImage = resolvedAfter ?? resolvedBefore;
  const visibleRange = useMemo(
    () =>
      visiblePctRange({
        width: displayWidth,
        height: displayHeight,
        rotate,
        crop,
        imageWidth: decodedImage?.width() ?? 0,
        imageHeight: decodedImage?.height() ?? 0,
        // Passed since crops became off-centre: a mirror moves an asymmetric
        // margin, and every margin used to be symmetric. See that function.
        flipH,
        flipV,
      }),
    [displayWidth, displayHeight, rotate, crop, decodedImage, flipH, flipV]
  );

  const cmp = useSharedValue(clampToRange(initialCompare, visibleRange.min, visibleRange.max));
  // A JS-thread mirror of `cmp` that exists ONLY for accessibilityValue.
  // `cmp` itself is a SharedValue written from gesture worklets precisely so
  // dragging causes no React render (this file's whole reason for existing),
  // and mirroring every touch sample into state would undo that. So this is
  // updated by the two paths that are already renders — the dividerEnabled
  // effect below and the accessibility actions — and NOT by the drag. The
  // consequence, stated rather than hidden: after a sighted drag the
  // announced percentage is stale until the divider is next moved by one of
  // those two paths.
  const [a11yCmp, setA11yCmp] = useState(() =>
    clampToRange(initialCompare, visibleRange.min, visibleRange.max)
  );
  const startPct = useSharedValue(initialCompare);
  const near = useSharedValue(false);
  const peek = useSharedValue(0);
  const zoomScale = useSharedValue(1);
  const savedZoomScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);
  // Window coordinates at pan start — see screenDeltaToCardSpace.
  const panStartAbsX = useSharedValue(0);
  const panStartAbsY = useSharedValue(0);
  // Mirrors the `dividerEnabled` prop into a SharedValue so gesture
  // worklets (which run off the UI thread, not on re-render) can read its
  // current value — see `eff` below.
  const dividerActive = useSharedValue(dividerEnabled);

  // Nudges `cmp` into the valid range whenever it changes — most notably
  // once an image finishes decoding and the true range is known for the
  // first time (it's [0, 100] — unclamped — until then), but also if the
  // box/crop/rotation change later (clamped in place, not recentred, so a
  // mid-compare rotate doesn't reset a drag in progress). The two
  // exceptions are the actual `dividerEnabled` transitions: turning it ON
  // jumps to the middle of the visible image every time (so the divider is
  // never launched already parked at one edge), and turning it OFF returns
  // to fully-after, same as before.
  const wasDividerEnabled = useRef(dividerEnabled);
  useEffect(() => {
    const justEnabled = dividerEnabled && !wasDividerEnabled.current;
    const target = !dividerEnabled
      ? visibleRange.min
      : justEnabled
        ? (visibleRange.min + visibleRange.max) / 2
        : clampToRange(cmp.value, visibleRange.min, visibleRange.max);
    cmp.value = withTiming(target, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
    setA11yCmp(target);
    if (justEnabled) {
      // Activating compare always zooms back out to 1x — the divider only
      // ever shows at 1x (see `eff`/`dividerVisibleStyle`), so turning it on
      // while pinched in would otherwise land on the full-original fallback
      // below with nothing draggable until the user zoomed out themselves.
      zoomScale.value = withTiming(1, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
      savedZoomScale.value = 1;
      translateX.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
      translateY.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
      savedTranslateX.value = 0;
      savedTranslateY.value = 0;
    }
    dividerActive.value = dividerEnabled;
    wasDividerEnabled.current = dividerEnabled;
  }, [dividerEnabled, visibleRange.min, visibleRange.max, cmp, zoomScale, savedZoomScale, dividerActive, translateX, translateY, savedTranslateX, savedTranslateY]);

  // `visibleRange.max` (not a bare 100): peeking should reveal the original
  // up to the image's own true edge, not the canvas's — see this file's own
  // header note and visiblePctRange's in beforeAfterGeometry.ts. Zoomed in
  // WHILE the divider is active falls back to the same full-original view,
  // same as a long-press peek — see this file's own header note on why.
  const eff = useDerivedValue(() =>
    effectiveCompare(!!peek.value || (dividerActive.value && zoomScale.value > 1), cmp.value, visibleRange.max)
  );
  /** Where the photo actually is on screen, every frame — the card's
   *  bounding box once `turnV`/`turnScaleVal` have been applied, expressed
   *  in the anchor's own coordinates. Everything below that must not turn
   *  with the photo is measured from this. */
  const presented = useDerivedValue(() => {
    const extent = presentedExtent(width, height, turnV.value, turnScaleVal.value);
    return {
      width: extent.width,
      height: extent.height,
      left: (width - extent.width) / 2,
      top: (height - extent.height) / 2,
    };
  });
  /** The split, in those same coordinates: the left edge of the after pane. */
  const splitX = useDerivedValue(() => presented.value.left + (presented.value.width * eff.value) / 100);
  // No extra clamp here beyond the `-KNOB_RADIUS` centering offset below —
  // `cmp`/`eff` are already bounded to the picture's own rendered edges
  // (visibleRange, not a hardcoded inset), so the knob travels exactly as
  // far as the photo does, edge included, rather than stopping some fixed
  // number of pixels short of it.


  const pinch = Gesture.Pinch()
    .onStart(() => {
      'worklet';
      savedZoomScale.value = zoomScale.value;
    })
    .onUpdate((e) => {
      'worklet';
      const nextScale = Math.min(Math.max(savedZoomScale.value * e.scale, 1), MAX_ZOOM);
      zoomScale.value = nextScale;
      const clamped = clampPanOffset(translateX.value, translateY.value, width, height, nextScale);
      translateX.value = clamped.x;
      translateY.value = clamped.y;
    })
    .onEnd(() => {
      'worklet';
      savedZoomScale.value = zoomScale.value;
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      if (zoomScale.value <= 1.001) {
        translateX.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateY.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    })
    .onFinalize(() => {
      'worklet';
      savedZoomScale.value = zoomScale.value;
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      if (zoomScale.value <= 1.001) {
        translateX.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateY.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    });

  // Unified Pan gesture: handles both photo dragging when zoomed in and
  // compare divider dragging when at 1x zoom with dividerEnabled active.
  // Using a single Pan recognizer with activeOffset prevents competing Pan
  // recognizers from conflicting or locking out touches on iOS UIKit.
  const pan = Gesture.Pan()
    .activeOffsetX([-5, 5])
    .activeOffsetY([-5, 5])
    .minPointers(1)
    .maxPointers(1)
    .onBegin((e) => {
      'worklet';
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      panStartAbsX.value = e.absoluteX;
      panStartAbsY.value = e.absoluteY;
      if (zoomScale.value <= 1.001 && dividerActive.value) {
        // Across the PRESENTED rect, not the layout box: the photo may be a
        // quarter turn away from the box it is laid out in.
        const box = presented.value;
        const pct = clampPct(box.width > 0 ? ((e.x - box.left) / box.width) * 100 : 0);
        near.value = isNearDivider(pct, cmp.value);
        startPct.value = pct;
      }
    })
    .onStart((e) => {
      'worklet';
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      panStartAbsX.value = e.absoluteX;
      panStartAbsY.value = e.absoluteY;
    })
    .onUpdate((e) => {
      'worklet';
      if (zoomScale.value > 1.001) {
        // The offset is written into `zoomStyle`, which sits INSIDE
        // `cardStyle`'s quarter turn — so a window-space drag has to come
        // back through that turn first. This branch used to add
        // e.translationX/Y straight in, which is right only while the photo
        // is upright; on a turned photo it slid the picture sideways.
        // PhotoStage had the mirror-image of the same bug.
        const local = screenDeltaToCardSpace(
          e.absoluteX - panStartAbsX.value,
          e.absoluteY - panStartAbsY.value,
          turnV.value,
          turnScaleVal.value
        );
        const targetX = savedTranslateX.value + local.x;
        const targetY = savedTranslateY.value + local.y;
        const clamped = clampPanOffset(targetX, targetY, width, height, zoomScale.value);
        translateX.value = clamped.x;
        translateY.value = clamped.y;
      } else if (dividerActive.value) {
        const box = presented.value;
        const pct = clampPct(box.width > 0 ? ((e.x - box.left) / box.width) * 100 : 0);
        if (shouldCommitDrag(near.value, pct, startPct.value)) {
          cmp.value = clampToRange(pct, visibleRange.min, visibleRange.max);
          peek.value = 0;
        }
      }
    })
    .onEnd(() => {
      'worklet';
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    })
    .onFinalize(() => {
      'worklet';
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    });

  // The default minDuration/maxDuration on LongPress/Tap are 500ms — both
  // must be set explicitly here or peek/tap feel broken (Step 16's own note).
  // Deliberately NOT gated by `dividerEnabled` — peeking at the original is
  // meant to always work once there's anything to peek at, per this file's
  // own header note.
  const hold = Gesture.LongPress()
    .minDuration(200)
    .maxDistance(8)
    .onStart(() => {
      'worklet';
      if (zoomScale.value > 1.001) return;
      peek.value = 1;
    })
    .onEnd(() => {
      'worklet';
      peek.value = 0;
    })
    .onFinalize(() => {
      'worklet';
      peek.value = 0;
    });

  // Zoomed in, there's nothing for a tap to snap to — `eff` above already
  // forces the full original for as long as the pinch lasts, and the
  // divider itself is hidden (`dividerVisibleStyle`), so this is a no-op
  // until the user zooms back out to 1x.
  const tap = Gesture.Tap()
    .maxDuration(200)
    .maxDistance(4)
    .onEnd(() => {
      'worklet';
      if (zoomScale.value > 1.001 || !dividerActive.value) return;
      const target = clampToRange(tapSnapTarget(cmp.value), visibleRange.min, visibleRange.max);
      cmp.value = withTiming(target, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDelay(250)
    .maxDistance(16)
    .onEnd(() => {
      'worklet';
      if (zoomScale.value > 1.05) {
        zoomScale.value = withTiming(1, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateX.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateY.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        savedZoomScale.value = 1;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      } else {
        const targetScale = 2.5;
        zoomScale.value = withTiming(targetScale, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateX.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        translateY.value = withTiming(0, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
        savedZoomScale.value = targetScale;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    });

  const composedGesture = Gesture.Simultaneous(
    pinch,
    pan,
    doubleTap,
    Gesture.Exclusive(tap, hold)
  );

  // Both tags are OFF unless something is actually showing a split. At rest
  // — `cmp` fully after, which is where this opens and where it spends most
  // of its life — the AFTER tag used to be the only thing on screen: a
  // permanent label over the photo restating what the photo already was.
  //
  // So: the divider button shows the pair and they cross-fade with the split
  // as before, and a long-press peek shows BEFORE on its own, because that
  // is the one moment the picture alone does not say which version you are
  // looking at. Nothing otherwise.
  const beforeTagStyle = useAnimatedStyle(() => ({
    opacity:
      dividerActive.value || peek.value
        ? interpolate(eff.value, TAG_FADE_BAND, [0, 1], Extrapolation.CLAMP)
        : 0,
  }));
  const afterTagStyle = useAnimatedStyle(() => ({
    opacity: dividerActive.value ? interpolate(eff.value, TAG_FADE_BAND, [1, 0], Extrapolation.CLAMP) : 0,
  }));
  /** The card transform both panes ride. One style object, used twice, so
   *  the two panes cannot drift apart by construction — they are the same
   *  photo at the same angle, and only the band below decides how much of
   *  the upper one you see. */
  const cardStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${turnV.value}rad` }, { scale: turnScaleVal.value }],
  }));

  /** THE SPLIT. It used to be a Skia clip rect inside the Canvas, hoisted
   *  outside the rotate group so it stayed screen-space; now that the whole
   *  card turns instead of the pixels, "outside the rotation" means outside
   *  the card, so it is a plain overflow:hidden band in the anchor's own
   *  coordinates. Same guarantee, one level up: the band's edge IS the
   *  divider the user sees, so the line and the pixels cannot disagree
   *  about where the split is, at any angle.
   *
   *  The bar runs top to bottom and travels left and right: original to the
   *  left of it, edited to the right. */
  const bandStyle = useAnimatedStyle(() => ({
    left: splitX.value,
    top: presented.value.top,
    width: Math.max(0, presented.value.left + presented.value.width - splitX.value),
    height: presented.value.height,
  }));
  /** The after pane inside that band, pulled back to where the before pane
   *  is. The translate comes FIRST so it lands in the band's coordinates,
   *  after the rotate/scale have done their work about the card's centre. */
  const clippedCardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: -splitX.value },
      { translateY: -presented.value.top },
      { rotate: `${turnV.value}rad` },
      { scale: turnScaleVal.value },
    ],
  }));

  /** The corner tags' own frame: the photo's screen rectangle. Outside both
   *  the rotation and the zoom, so BEFORE stays in the top-left of what you
   *  can see and AFTER in the top-right of it, upright, at every angle. */
  const tagLayerStyle = useAnimatedStyle(() => ({
    left: presented.value.left,
    top: presented.value.top,
    width: presented.value.width,
    height: presented.value.height,
  }));

  // The divider (line + knob) is rendered OUTSIDE the zoomed Animated.View
  // below (same as the corner tags) so its own SIZE never scales with
  // pinch-zoom — no knob inflating to a huge circle, no counter-scale hack
  // needed. It still has to visually track the photo's own split point
  // though, since the band's edge DOES move under `zoomStyle`'s scale — so
  // this replicates that same "scale about the box's own center" transform
  // math by hand, in unscaled units: -KNOB_RADIUS centers the 28px-wide
  // divider container (line at its own center, per styles.dividerLine's
  // left:13) on the zoom-adjusted point, pure layout math, not a clamp.
  const knobStyle = useAnimatedStyle(() => {
    const scaledX = width / 2 + (splitX.value - width / 2) * zoomScale.value;
    return {
      top: presented.value.top,
      height: presented.value.height,
      transform: [{ translateX: scaledX - KNOB_RADIUS }],
    };
  });
  // Same split point as `knobStyle`, but expressed relative to the photo's
  // own rectangle rather than the slider box, because the line now lives
  // inside a layer pinned to that rectangle. -1 centres the 2px line on the
  // split instead of hanging it to the right of it.
  const lineStyle = useAnimatedStyle(() => {
    const scaledX = width / 2 + (splitX.value - width / 2) * zoomScale.value;
    return { transform: [{ translateX: scaledX - presented.value.left - 1 }] };
  });
  // The divider only shows at 1x — hidden (not unmounted, it's non-interactive
  // either way via pointerEvents="none") the instant a pinch starts, back the
  // instant it ends, matching `eff`'s own full-original fallback above.
  const dividerVisibleStyle = useAnimatedStyle(() => ({ opacity: zoomScale.value > 1 ? 0 : 1 }));
  // The CORNER TAGS stay put at their fixed size/position when zoomed, same
  // convention as PhotoStage.tsx's zoomContent — and now so does the
  // divider (line + knob), rendered as a sibling below rather than inside
  // this transformed view; `knobStyle` above does the position tracking by
  // hand instead of inheriting it for free, so its own size stays constant.
  const zoomStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: zoomScale.value },
    ],
  }));

  // `cmp` is the LEFT EDGE of the after pane (this file's axis convention),
  // so the share of the EDITED version on screen — the thing worth
  // announcing — is its complement.
  const afterPct = Math.round(100 - a11yCmp);

  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      const action = event.nativeEvent.actionName;
      if (action !== 'increment' && action !== 'decrement') return;
      // "Increment" means more of the EDITED version, which moves the
      // divider LEFT, which is a LOWER cmp — the axis convention again.
      const delta = action === 'increment' ? -A11Y_COMPARE_STEP : A11Y_COMPARE_STEP;
      const next = clampToRange(a11yCmp + delta, visibleRange.min, visibleRange.max);
      if (next === a11yCmp) return;
      setA11yCmp(next);
      // The same SharedValue pan.onUpdate writes, animated the same way the
      // tap-snap animates it — this is the drag's own state, reached
      // without a drag, not a parallel one.
      cmp.value = withTiming(next, { duration: TAP_SNAP_DURATION, easing: curve.emphasized });
    },
    [a11yCmp, visibleRange.min, visibleRange.max, cmp]
  );

  const renderCornerTag = useCallback(
    // ONE tag, not a pair. There used to be an AFTER tag in the opposite
    // corner cross-fading against this one, and at rest — `cmp` fully after,
    // which is where this component opens and spends most of its life — it
    // was the only thing on screen, a permanent label over the photo saying
    // what the photo already was. It also had to be re-pinned and
    // counter-rotated once the stage started turning the whole photo card
    // (PhotoStage.tsx's geometry note), i.e. a second thing to keep in sync
    // through a rotation for no read it was giving. BEFORE earns its place:
    // it appears only as the divider actually reveals the original, and says
    // something the pixels alone do not.
    //
    // It stays out of the reading order: it is a visual read-out of the
    // split, which the container's own accessibilityLabel/Value states
    // directly, and a screen reader cannot perceive the opacity that makes
    // it true.
    (label: string, style: ReturnType<typeof useAnimatedStyle>, side: 'left' | 'right') => (
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[styles.tag, side === 'left' ? styles.tagLeft : styles.tagRight, style]}
      >
        <BlurView intensity={30} tint="dark" style={StyleSheet.absoluteFill} />
        <AppText variant="cornerTag" color={colors.bone}>
          {label}
        </AppText>
      </Animated.View>
    ),
    []
  );

  return (
    <GestureDetector gesture={composedGesture}>
      {/* One accessible element for the whole comparison. `adjustable` is
          claimed ONLY while the divider is live, because that is the only
          state in which increment/decrement actually move anything — a
          control that announces "swipe up or down to adjust" and then does
          nothing is worse than one that stays silent about it. Pinch-zoom
          and double-tap-to-zoom have no screen-reader equivalent here and
          are not advertised; long-press-to-peek works but is described in
          the hint rather than being operable, since a screen reader's own
          long press is taken. */}
      <View
        collapsable={false}
        accessible
        accessibilityRole={dividerEnabled ? 'adjustable' : 'image'}
        accessibilityLabel={
          dividerEnabled
            ? `Before and after comparison, showing ${afterPct} percent of the edited version`
            : 'Edited photo'
        }
        accessibilityHint={
          dividerEnabled
            ? `Swipe up or down to move the divider between ${beforeLabel.toLowerCase()} and ${afterLabel.toLowerCase()}.`
            : `Touch and hold the photo to peek at the ${beforeLabel.toLowerCase()}. Use Compare in the header for a draggable before and after divider.`
        }
        accessibilityValue={
          dividerEnabled ? { min: 0, max: 100, now: afterPct, text: `${afterPct} percent edited` } : undefined
        }
        accessibilityActions={
          dividerEnabled
            ? [
                { name: 'increment', label: `Show more of the ${afterLabel.toLowerCase()}` },
                { name: 'decrement', label: `Show more of the ${beforeLabel.toLowerCase()}` },
              ]
            : undefined
        }
        onAccessibilityAction={dividerEnabled ? handleAccessibilityAction : undefined}
        style={{ width, height }}
      >
        {/* THE BEFORE PANE — the whole card, always drawn in full. It
            carries the drop shadow for both, since the after pane is the
            same card at the same place and a second shadow would just
            double it. */}
        <Animated.View style={[styles.pane, styles.paneShadow, { width, height }, cardStyle]}>
          <View style={styles.paneClip}>
            <Animated.View style={[{ width, height }, zoomStyle]}>
              <Canvas style={{ width, height }}>
                {resolvedBefore && (
                  <Group
                    origin={{ x: width / 2, y: height / 2 }}
                    transform={[{ scaleX: flipH ? -1 : 1 }, { scaleY: flipV ? -1 : 1 }]}
                  >
                    <Group clip={Skia.XYWHRect(imgX, imgY, imgW, imgH)}>
                      <SkiaImage image={resolvedBefore} x={fullX} y={fullY} width={fullW} height={fullH} fit="contain" />
                    </Group>
                  </Group>
                )}
              </Canvas>
            </Animated.View>
          </View>
        </Animated.View>

        {/* THE AFTER PANE — the same card, the same transform, showing only
            through a band of the STAGE, not of the photo. That band is the
            split: its top edge is the line the user drags, so the two can
            never disagree about where the division is, at any angle. The
            band is a sibling of the card rather than a clip inside it for
            exactly that reason — nested inside, it turned with the photo,
            and a quarter turn stood the divider on its side. */}
        <Animated.View style={[styles.band, bandStyle]}>
          <Animated.View style={[styles.pane, { width, height }, clippedCardStyle]}>
            <View style={styles.paneClip}>
              <Animated.View style={[{ width, height }, zoomStyle]}>
                <Canvas style={{ width, height }}>
                  {resolvedAfter && (
                    <Group
                      origin={{ x: width / 2, y: height / 2 }}
                      transform={[{ scaleX: flipH ? -1 : 1 }, { scaleY: flipV ? -1 : 1 }]}
                    >
                      <Group clip={Skia.XYWHRect(imgX, imgY, imgW, imgH)}>
                        <SkiaImage image={resolvedAfter} x={fullX} y={fullY} width={fullW} height={fullH} fit="contain">
                          <ColorMatrix matrix={afterColorMatrix} />
                        </SkiaImage>
                      </Group>
                    </Group>
                  )}
                </Canvas>
              </Animated.View>
            </View>
          </Animated.View>
        </Animated.View>

        {dividerEnabled && (
          // The knob is a drawing of the value, not a second control — it
          // is already `pointerEvents: none` (the drag is on the whole
          // surface), so it drops out of the reading order too.
          <Animated.View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={[styles.divider, knobStyle, dividerVisibleStyle]}
          >
            <View style={styles.knob}>
              <CompareChevronIcon size={13} />
            </View>
          </Animated.View>
        )}

        {dividerEnabled && (
          // The LINE is clipped to the photo's rounded rectangle; the knob
          // above deliberately is not. A straight full-height line drawn
          // over a corner-rounded photo runs past the curve at both ends
          // and hangs in the background — most visible with the split at
          // either edge, which is exactly where it is easiest to drag it.
          // The knob is a different case: it is meant to overhang, the way
          // a handle on a rail does, so it stays outside this clip.
          <Animated.View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={[styles.dividerClip, tagLayerStyle, dividerVisibleStyle]}
          >
            <Animated.View style={[styles.dividerLine, lineStyle]} />
          </Animated.View>
        )}

        {/* The tags' frame is the photo's SCREEN rectangle, so they sit in
            its corners without ever entering its rotation. */}
        <Animated.View pointerEvents="none" style={[styles.tagLayer, tagLayerStyle]}>
          {renderCornerTag(beforeLabel, beforeTagStyle, 'left')}
          {renderCornerTag(afterLabel, afterTagStyle, 'right')}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  tag: {
    // No `top` here: the corner is tagTop/tagBottom's to choose. Left in, it
    // pinned both tags to the top AND (with tagBottom's `bottom`) stretched
    // the lower one into a full-height translucent slab down the photo.
    position: 'absolute',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  // One tag per pane, each in the top corner of the half it names.
  tagLeft: { top: 12, left: 12 },
  tagRight: { top: 12, right: 12 },
  // Both panes are absolutely positioned at the anchor's origin at the
  // card's LAYOUT size, and reach their on-screen size and angle through a
  // transform — so the anchor never resizes when the photo turns.
  pane: {
    position: 'absolute',
    top: 0,
    left: 0,
    borderRadius: stage.radius,
    backgroundColor: colors.photoBox,
  },
  // Split across two views for the reason PhotoStage.tsx's own box/clip
  // pair is: a view that clips its children clips its own shadow too.
  paneShadow: { boxShadow: shadow.photoStage } as ViewStyle,
  paneClip: {
    flex: 1,
    borderRadius: stage.radius,
    overflow: 'hidden',
  },
  band: {
    position: 'absolute',
    overflow: 'hidden',
  },
  tagLayer: {
    position: 'absolute',
  },
  divider: {
    position: 'absolute',
    left: 0,
    width: 28,
    alignItems: 'center',
  },
  dividerClip: {
    position: 'absolute',
    borderRadius: stage.radius,
    overflow: 'hidden',
  },
  dividerLine: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: 'rgba(255,255,255,0.9)',
  },
  knob: {
    position: 'absolute',
    top: '50%',
    marginTop: -14,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.95)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
