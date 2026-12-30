// mobile/src/imaging/PhotoStage.tsx
//
// Step 18. Composes Step 15's adjust filter, Step 16's BeforeAfterSlider (or
// the live single-image view when not comparing), Step 17's MaskCanvas, and
// the two info chips. flex:1, padding 14/22px (design/layout.ts's `stage`
// tokens), radius 16, the photoStage drop shadow, aspect per ADR-003 §C3
// (imaging/stageGeometry.ts).
//
// Two layers, not one, and for a specific reason: `styles.box` carries the
// radius and the drop shadow with NO overflow clipping (clipping a view
// also clips its own shadow, since the shadow is part of that layer);
// `styles.clip` — a plain child, same radius, `overflow: hidden` — does the
// actual corner clipping of the photo/mask content. Neither one currently
// carries a `transform`. Step 18's own note is that Android has known bugs
// combining radius + overflow + transform on the SAME view — worth
// remembering when Step 19 adds the photo-shrink animation: that transform
// belongs on an ancestor of `styles.box` (`sizeMorph` below is exactly
// that), not on `styles.clip` itself. RN 0.81.5's `boxShadow` covers the large coloured shadow;
// VERIFY ON ANDROID — design/elevation.ts's shadowLegacy.photoStage is the
// pre-built fallback if that verification fails, a one-line switch rather
// than a redesign.
//
// Measuring available space is deliberately NOT this component's job —
// maxWidth/maxHeight come in as props. Step 19's useStageLayout owns
// turning window dimensions, safe-area insets and keyboard height into
// those two numbers; mixing that concern in here would make this
// untestable in isolation the way stageGeometry.ts is.
//
// That rule was briefly broken and is worth the warning: this file used to
// ALSO measure its own frame with onLayout and clamp maxHeight to it,
// because stageLayout.ts's maxHeight left the prompt tray's height out and
// so ran a few hundred px too generous. The measured view was the same one
// carrying insetStyle's animated marginBottom, so onLayout fired on every
// frame of that 340ms animation and a raw read could stick at a mid-flight
// (sometimes ~0) height forever — which was patched with a debounce longer
// than the animation (duration.sheet + 80 = 420ms). The result on screen
// was two shrinks, not one: the photo snapped to the too-generous size the
// instant the keyboard opened — overlapping the header, since the box was
// then taller than the frame that centres it — sat there for the best part
// of a second, and only then jumped to its real size when the debounce
// finally committed. The fix was to make stageLayout.ts's number honest
// (it subtracts the tray now) rather than to correct it from here. If the
// photo is ever mis-sized again, the terms in computeStageAvailableSpace
// are the place to fix it; a second, measured opinion cannot be made to
// arrive in time.
//
// This component can't be mounted in Jest at all: it composes MaskCanvas,
// whose usePathValue (from @shopify/react-native-skia's Reanimated
// integration) isn't implemented in jest-expo's Skia mock, the same
// CanvasKit-WASM gap BeforeAfterSlider.tsx hits with Skia.XYWHRect. The one
// piece of this file's own logic that's pure — the aspect-clamp box math —
// lives in stageGeometry.ts and is tested there. Everything else (the
// responsive resize behaviour, the 336px/340ms sheet-inset animation, the
// Android radius/shadow/clip verification) is Step 18's own manual
// acceptance clause.
//
// Step 19's photo-shrink update: this component doesn't know about prompt
// focus at all — useStageLayout.ts folds the shrink into the `maxHeight` it
// hands back, so all PhotoStage sees is a smaller/larger `maxHeight` prop
// like any other resize. Making that size CHANGE smooth is the whole of the
// problem, and it took three tries to get right; the two that failed are
// worth writing down, because both look correct in a diff.
//
// (1) Reanimated's LinearTransition `layout` prop on the sized box. It never
//     ran: the box's own parent animated a LAYOUT prop (an animated
//     marginBottom) from the UI thread and the tray below it grew 48->86 on
//     its own 320ms, so the subtree was re-laid out on nearly every frame
//     and the layout animation was cancelled as fast as it was started.
//     What reached the screen was two or three frames of a half-sized box
//     hard against the LEFT edge of the frame — width committed,
//     `alignItems: center` origin not yet.
//
// (2) Keeping the layout size as the TARGET and playing the change as a
//     scale from oldSize/newSize back to 1. Smooth in principle, and the
//     children (Canvas/BeforeAfterSlider/MaskCanvas take their size as
//     NUMERIC PROPS, so they cannot follow an animated parent) came along
//     for free. But the layout size is committed by React and the scale is
//     written to the UI thread, and those two land on DIFFERENT frames in
//     whichever order the scheduler feels like: from a passive effect the
//     box snapped to its new size for a frame before the scale pulled it
//     back; from useLayoutEffect the scale arrived first and blew the
//     still-full-size box up to ~2x for a frame. Either way Skia also
//     repainted a frame or two late, so the shrunk box briefly showed the
//     OLD, larger drawing clipped by `styles.clip` — a hard zoom-crop of
//     the photo, mid-transition.
//
// (3) What's here now: THE LAYOUT SIZE NEVER CHANGES. The box is laid out
//     and painted once at `renderBox` — useStageLayout's restingMaxHeight,
//     the largest this photo ever gets on this screen — and every smaller
//     state is `sizeMorph`, a scale, animated on the UI thread. There is no
//     second commit to race, nothing for Skia to repaint (it is always
//     drawing at full size, so a shrunk photo is a DOWNsample, never a
//     magnified or clipped one), and the children need no size animation
//     because their size genuinely never changes. `targetScale` is safe to
//     apply uniformly because stageGeometry clamps the box to a fixed
//     aspect per photo: width and height always scale by the same ratio.
//
// Position is part of the same transform, for the same reason: the photo
// stays CENTRED in whatever space the chrome leaves it (a landscape photo
// pinned to the top wall leaves half the screen dead), but the centring is
// an animated translateY on this same clock rather than a
// `justifyContent: center` that resolves against a frame whose height the
// tray is animating underneath it. The two corner chips are the one thing
// that must NOT scale (a 9px label at 0.5x is unreadable), so they
// counter-scale about their own corner.
import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Platform, Pressable, StyleSheet, View, ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import { Canvas, ColorMatrix, Group, Image as SkiaImage, Paint, Skia, useImage } from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { colors, radii } from '../design';
import { shadow } from '../design/elevation';
import { stage as stageLayout } from '../design/layout';
import { curve, duration } from '../design/motion';
import { AppText } from '../design/components/AppText';
import { CloseIcon } from '../design/icons/close';
import type { MaskStroke, NormalisedRect } from '../domain/types';
import { BeforeAfterSlider } from './BeforeAfterSlider';
import { MaskCanvas } from './MaskCanvas';
import { strokesToBaseSpace } from './maskGeometry';
import { clampPanOffset, computeStageBox, screenDeltaToCardSpace } from './stageGeometry';
import type { Quarter } from './geometryTransition';
import { quarterFitScale, rotatedSource, rotationDelta, unrotatedSource } from './geometryTransition';

interface PhotoStageProps {
  maxWidth: number;
  maxHeight: number;
  /** useStageLayout's restingMaxHeight — the size the photo is RENDERED at,
   *  always. See this file's header: `maxHeight` only chooses the scale. */
  renderMaxHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  rotate?: 0 | 90 | 180 | 270;
  flipH?: boolean;
  flipV?: boolean;
  // Fractions of the (unrotated) source image — see domain/types.ts's
  // NormalisedRect. Applied BEFORE flip/rotate, both here and in
  // BeforeAfterSlider.tsx: crop the print, then flip/turn it.
  crop?: NormalisedRect | null;
  topInset: number; // useStageLayout's topInset — the header/status-bar clearance maxHeight was already sized around
  imageUri: string;
  adjustColorMatrix: SharedValue<number[]>;
  versionLabel: string; // e.g. "VERSION 2 OF 3"
  hasMask: boolean; // shows the "Area ✕" chip
  /** design_handoff_brush_mask_edit_flow's canvas-level "Area ✕" chip — a
   *  quick clear that doesn't require re-opening the brush mode at all. Only
   *  meaningful while `hasMask`; omit it (as no other PhotoStage mount does)
   *  and the chip falls back to the plain, non-pressable label it always
   *  was, rather than becoming a dead-looking button. */
  onClearMask?: () => void;
  /** Extra controls laid over the photo, inside the same upright layer as
   *  the corner chips (so they sit on the photo's own bounding box and do
   *  not turn with it) — the template editor's idea chips. */
  overlay?: React.ReactNode;

  // Mounts BeforeAfterSlider (so long-press-to-peek and the corner tags work)
  // the moment there's anything to compare — automatic, same as
  // domain/selectors.ts's hasEdits. `dividerEnabled` is the separate,
  // explicit one: EditorScreen.tsx's header-icon toggle, which only gates
  // the persistent draggable divider on top of that.
  comparing?: boolean;
  dividerEnabled?: boolean;
  compareBeforeUri?: string;
  compareBeforeLabel?: string; // "BEFORE" pre-V2, "ORIGINAL" from V2 on — see BeforeAfterSlider.tsx

  masking?: boolean;
  maskStrokes?: MaskStroke[];
  brushRadius?: number;
  erase?: boolean;
  onMaskStrokeComplete?: (stroke: MaskStroke) => void;

  // EditorScreen.tsx sets this once stageLayout.ts's scrimAmount says the
  // photo has shrunk past a reasonable size for the keyboard/tray to fit —
  // a plain boolean, like `hasMask`/`comparing`, not the focus state itself
  // (see this file's header note: no prompt-focus awareness in here).
  dimmed?: boolean;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const NOOP = () => undefined;
const MAX_ZOOM = 4;
/** What a crop's size settles in FROM, as a fraction of where it lands. A
 *  grow, deliberately, rather than a morph from the photo's previous
 *  on-screen height: a portrait crop becoming a landscape one is a much
 *  shorter box, so matching the old height would start the new frame well
 *  past the stage and over the header before shrinking back into it. 6% is
 *  enough to read as movement and small enough never to leave the bounds
 *  `computeStageBox` already fitted the photo into. */
const CROP_SETTLE_FROM = 0.94;
/** ...and what it fades in from.
 *
 *  Low, and for a specific frame. A crop changes two things on two different
 *  channels: the Skia drawing (a React prop) and the box's layout (Yoga),
 *  and Skia repaints first. For one frame the photo is therefore the NEW
 *  crop drawn inside the OLD box — `fit="contain"` shows a square crop as a
 *  square inscribed in the portrait frame it is replacing, measured at
 *  251x251 inside a 251x377 box on a screen recording. Nothing can make
 *  those two land together while one is a layout prop and the other is a
 *  draw call; what CAN be done is to have almost nothing on screen while it
 *  happens. At 0.45 that frame was still plainly legible. */
const CROP_FADE_FROM = 0.12;

export function PhotoStage({
  maxWidth,
  maxHeight,
  renderMaxHeight,
  sourceWidth,
  sourceHeight,
  rotate = 0,
  flipH = false,
  flipV = false,
  crop = null,
  topInset,
  imageUri,
  adjustColorMatrix,
  versionLabel,
  hasMask,
  onClearMask,
  overlay,
  comparing = false,
  dividerEnabled = false,
  compareBeforeUri,
  compareBeforeLabel = 'ORIGINAL',
  masking = false,
  maskStrokes = [],
  brushRadius = 0.13,
  erase = false,
  onMaskStrokeComplete = NOOP,
  dimmed = false,
}: PhotoStageProps) {
  // Loaded unconditionally (not just when !comparing) so toggling out of
  // compare mode shows the live view instantly rather than re-decoding.
  const image = useImage(imageUri);

  // The compare view is gated on its BEFORE image being decoded, not just on
  // `comparing`. `comparing` flips true the instant the first edit lands
  // (EditorScreen's projectHasEdits), which unmounted this component's
  // single-image branch — throwing away the image it had already decoded —
  // and mounted BeforeAfterSlider, which then started TWO fresh decodes and
  // painted nothing until they finished. What that looked like was the
  // photo blanking to `colors.photoBox` (#0B0A0A, i.e. black) for a second
  // or two every time you moved a slider for the first time. Decoding the
  // before-image here instead means the live view stays up, fully painted,
  // until the swap can be seamless — and it is seamless, because
  // BeforeAfterSlider opens fully-after (initialCompare 0), which is the
  // same picture this branch is already showing.
  const compareBeforeImage = useImage(compareBeforeUri ?? null);
  const showCompare = comparing && !!compareBeforeUri && !!compareBeforeImage;
  // maxWidth/maxHeight ARE the available space between topInset and the
  // tray/sheet — stageLayout.ts subtracts every piece of chrome, this
  // frame's own padding included. Nothing to measure, nothing to reconcile.
  //
  // The size everything below is laid out and painted at — and, now that the
  // photo turns in place, the one thing a quarter turn must NOT change.
  //
  // Two earlier versions got this wrong in opposite directions. The first cut
  // the angle straight into Skia's Group transform and let the layout box
  // swap with it, so the photo appeared already turned, at the wrong size and
  // too high, then grew and slid into place — reported, accurately, as "it
  // moves first and then rotates". The second held the layout box at the
  // orientation still on screen, animated a rotation plus a uniform scale on
  // top of it, and committed the new box once the turn finished. That turned
  // beautifully and then TORE at the commit, because the commit is four
  // changes travelling on three channels that do not land on the same frame:
  // the Yoga layout and the Skia repaint go with the React commit (and not
  // even as one frame — Skia repaints on its own schedule), while the
  // transforms are Reanimated values written from the UI thread. Read frame
  // by frame off a screen recording that is a frame with the photo drawn 180
  // degrees out, then a frame at full size, both AFTER the motion had
  // visibly stopped. No ordering fixes it, and no choice of values does
  // either: the layout box changes size while the on-screen size must not, so
  // something has to change on both channels in the same frame, and nothing
  // can.
  //
  // So THE LAYOUT BOX IS THE UNROTATED PHOTO, ALWAYS — the same lesson as
  // note (3) in this file's header, applied to the other axis. Skia paints
  // the photo the right way up at a size only the window, the source aspect
  // or a crop can change, and the quarter turn is a rotation plus a uniform
  // scale on the wrapper, held there for as long as the photo is turned.
  // Nothing commits, so there is nothing to tear: a rotation is two shared
  // values moving on the UI thread and not one React render. EditorScreen
  // hands the source dimensions already swapped for `rotate`, so they are
  // unswapped here and never swapped back.
  const baseSource = unrotatedSource(sourceWidth, sourceHeight, rotate);
  const box = computeStageBox(baseSource.width, baseSource.height, maxWidth, renderMaxHeight);

  /** The photo as PRESENTED at this rotation: the box above turned a quarter
   *  and scaled to fit the same bounds. `computeStageBox` of the swapped
   *  source gives that rectangle directly — both are the largest rect of
   *  their aspect inside the same bounds, so one is always the other
   *  transposed and scaled, which is what makes a single uniform scale exact
   *  rather than an approximation. */
  const shownSource = rotatedSource(baseSource, rotate);
  const displayBox = computeStageBox(shownSource.width, shownSource.height, maxWidth, renderMaxHeight);
  const targetTurnScale = quarterFitScale(box, displayBox, rotate);
  // The size it should currently APPEAR at, as a fraction of that — the
  // sheet/keyboard shrink, measured on the PRESENTED box, since that is the
  // one that has to fit. Uniform by construction: computeStageBox clamps
  // both to the same aspect, so width and height scale by the same ratio.
  const visibleBox = computeStageBox(shownSource.width, shownSource.height, maxWidth, maxHeight);
  const targetScale = displayBox.height > 0 ? Math.min(1, visibleBox.height / displayBox.height) : 1;
  // Where that scaled box has to sit to be CENTRED in the space actually
  // available to it. `styles.frame` lays the box out flush to the top (see
  // its comment) and this offset does the centring, rather than
  // `justifyContent: center` doing it — because a centred LAYOUT makes the
  // photo's position a function of the frame's own height, which is being
  // animated by the tray below it on a different clock, and that is what
  // used to throw the photo sideways mid-transition.
  //
  // Derived: with the anchor laid out flush at height H and a centre-anchored
  // scale s, its visible top lands at H/2 - sH/2 + t; centring wants it at
  // (available - sH)/2; solving gives t = (available - H)/2, which — note —
  // does not depend on s at all. So the offset is a function of the
  // available height alone, and it can animate on exactly the same clock as
  // the scale without the two ever disagreeing about where an edge is. It
  // does not depend on the ANGLE either, for the same reason: every
  // transform here is anchored on the anchor's own centre, and rotating
  // about a centre does not move it.
  //
  // H is `renderMaxHeight` — the anchor's height — and NOT the photo box's,
  // which is what it used to be. A crop is the one thing left that changes
  // the box (a rotation no longer does), and with H following the box this
  // offset changed with it: a React value, landing a frame before the
  // Reanimated write that compensated for it, so for one frame the photo
  // hung at the old offset over a box of the new height and jumped up over
  // the header. Pinning the anchor instead means the photo is centred in it
  // by Yoga, in the same commit that resizes it, and this number simply has
  // no reason to move. computeStageBox clamps the box to renderMaxHeight, so
  // the anchor is always at least as tall as what it holds.
  const targetOffsetY = (maxHeight - renderMaxHeight) / 2;

  const sizeMorph = useSharedValue(targetScale);
  const offsetMorph = useSharedValue(targetOffsetY);
  /** The angle actually on screen, in radians, and the uniform scale that
   *  belongs with it. Both ABSOLUTE, not deltas: there is no commit to
   *  return them to identity any more, so a turned photo simply stays a
   *  rotated wrapper for as long as it is turned. */
  const turn = useSharedValue((rotate * Math.PI) / 180);
  const turnScaleV = useSharedValue(targetTurnScale);
  /** The corner chips are the one thing that cannot ride the rotation (a
   *  sideways 9px label is unreadable), so they live outside it and track
   *  the turning photo's bounding box instead — which mid-turn is larger
   *  than the photo and would leave them hanging in the black either side
   *  of it. Out at the start of a turn, back at the end. */
  const chipFade = useSharedValue(1);
  /** Fades the stage back in as a crop settles. The aspect change itself is
   *  instant and always will be — see duration.cropSettle — so this is what
   *  covers the one frame where the photo changes shape. */
  const cropFade = useSharedValue(1);
  // THE DIM, written during RENDER — which is not where shared values
  // normally belong, and is exactly why it is here.
  //
  // The frame this covers happens BEFORE any effect runs. A crop changes the
  // Skia drawing and the box's Yoga layout in one React commit, and Skia
  // repaints first, so there is one frame showing the new crop inside the
  // old box — `fit="contain"` renders a square crop as a square inscribed in
  // the portrait frame it is replacing. Written from the layout effect
  // below, the dim reached its minimum one frame late (measured: the torn
  // frame at 107 luminance against 157 at rest, the floor arriving the frame
  // after). Written here it is queued to the UI thread before the commit
  // Skia repaints from, so the torn frame is drawn dark. The effect below
  // still owns fading it back.
  const paintedBox = useRef({ width: box.width, height: box.height });
  if (
    Math.abs(paintedBox.current.width - box.width) > 0.5 ||
    Math.abs(paintedBox.current.height - box.height) > 0.5
  ) {
    const previous = paintedBox.current;
    paintedBox.current = { width: box.width, height: box.height };
    if (
      previous.height > 0 &&
      box.height > 0 &&
      Math.abs(previous.width / previous.height - box.width / box.height) > 0.005
    ) {
      cropFade.value = CROP_FADE_FROM;
    }
  }

  // Degrees, and CONTINUOUS: 270 -> 0 is a right turn of 90, not a 270
  // unwind, so the angle accumulates rather than being read off the quarter.
  const shownQuarter = useRef<Quarter>(rotate);
  const shownAngle = useRef<number>(rotate);
  // The box height the morph was last reconciled against. A change in it is
  // the window, the source aspect or a crop — never a rotation any more —
  // and it is instant, so its compensation has to be instant too. Easing
  // into it from the previous box's numbers is what turned a geometry
  // change into a slide.
  const reconciledBox = useRef({ width: box.width, height: box.height });
  useLayoutEffect(() => {
    const turned = shownQuarter.current !== rotate;
    if (turned) {
      shownAngle.current += rotationDelta(shownQuarter.current, rotate);
      shownQuarter.current = rotate;
    }
    const angle = (shownAngle.current * Math.PI) / 180;
    // TWO questions about the layout box, not one, because they want
    // different answers.
    //
    // RESIZED asks whether the box moved at all, and decides whether the
    // morph needs re-pointing. That compensation has to be instant — easing
    // into it from the previous box's numbers is precisely what turned a
    // geometry change into a slide. Sub-pixel drift is not a resize.
    //
    // RESHAPED asks whether it changed SHAPE, and that is the one the settle
    // below belongs to, because reshaping is what a crop does and what the
    // eye needs carrying through. Size alone changing is the window, or a
    // source swap, and should pass without comment.
    //
    // They come apart more often than they look like they would:
    // `computeStageBox` clamps the box's aspect, so two different crops
    // routinely land on the same shape — a 9:16 Story crop and a roughly 3:4
    // source both clamp to the stage's own 3:4 — differing by a pixel or so
    // only because the source is not exactly 3:4. Answering one question for
    // both fired the whole settle on those: a dip to 45% and a grow back, a
    // flash for a crop that moved nothing, most often on the way back to
    // Original.
    const previous = reconciledBox.current;
    const resized =
      Math.abs(previous.height - box.height) > 0.5 || Math.abs(previous.width - box.width) > 0.5;
    const reshaped =
      previous.height > 0 &&
      box.height > 0 &&
      Math.abs(previous.width / previous.height - box.width / box.height) > 0.005;
    if (resized) {
      reconciledBox.current = { width: box.width, height: box.height };
      offsetMorph.value = targetOffsetY;
      turn.value = angle;
      turnScaleV.value = targetTurnScale;
      if (!reshaped) {
        sizeMorph.value = targetScale;
        return;
      }
      // The shape arrives in the frame React commits it in — it IS the
      // layout — and the size settles in behind it, which is the difference
      // between an edit landing and a jerk.
      const config = { duration: duration.cropSettle, easing: curve.photoResize };
      sizeMorph.value = targetScale * CROP_SETTLE_FROM;
      sizeMorph.value = withTiming(targetScale, config);
      // The opacity comes back faster than the size does, on `fade`'s own
      // 200ms: it is only covering the one torn frame, and holding the photo
      // dim for the whole settle would turn a transition into a flicker.
      cropFade.value = withTiming(1, { duration: duration.fade, easing: curve.photoResize });
      return;
    }
    if (turned) {
      // ONE clock for the whole turn: the angle, the fit scale AND the
      // shrink morph, which changes with a quarter turn too (a portrait box
      // is clamped by the sheet's reduced height, the landscape box it
      // becomes is not). Those used to be two durations on two effects, and
      // the size arrived 60ms before the angle did.
      const config = { duration: duration.photoTurn, easing: curve.photoTurn };
      turn.value = withTiming(angle, config);
      turnScaleV.value = withTiming(targetTurnScale, config);
      sizeMorph.value = withTiming(targetScale, config);
      offsetMorph.value = withTiming(targetOffsetY, config);
      chipFade.value = withSequence(
        withTiming(0, { duration: duration.press }),
        withDelay(duration.photoTurn - 2 * duration.press, withTiming(1, { duration: duration.press }))
      );
      return;
    }
    // One config, one frame, one clock for all three — see targetOffsetY
    // above. `turnScaleV` is in here because the window or a crop can change
    // the presented box without the photo turning at all.
    const config = { duration: duration.photoShrink, easing: curve.photoResize };
    sizeMorph.value = withTiming(targetScale, config);
    offsetMorph.value = withTiming(targetOffsetY, config);
    turnScaleV.value = withTiming(targetTurnScale, config);
  }, [
    rotate,
    targetScale,
    targetOffsetY,
    targetTurnScale,
    box.width,
    box.height,
    sizeMorph,
    offsetMorph,
    turn,
    turnScaleV,
    chipFade,
    cropFade,
  ]);

  const turnStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${turn.value}rad` }, { scale: turnScaleV.value }],
  }));

  // translateY is in UNSCALED units (matrix order: translate after scale),
  // which is what the derivation above assumes.
  const sizeMorphStyle = useAnimatedStyle(() => ({
    opacity: cropFade.value,
    transform: [{ translateY: offsetMorph.value }, { scale: sizeMorph.value }],
  }));

  // The chips ride inside the scaled subtree, so without this a 9px label
  // would render at whatever `sizeMorph` currently is. Counter-scaled about
  // their own corner (transformOrigin), so they keep their real size and
  // stay tucked into the corner they belong to.
  const chipCounterStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 / sizeMorph.value }],
  }));

  /** The chip layer: the turning photo's axis-aligned bounding box, in the
   *  laid-out box's own coordinates. At rest the turn is a whole number of
   *  quarters, so that bounding box IS the photo and a chip pinned to its
   *  top-left corner sits exactly where it always did. Mid-turn it is
   *  genuinely a bounding box and bigger than the photo, which is what
   *  `chipFade` covers. Sized from the same shared values the photo is, so
   *  it can never disagree with it about where an edge is. */
  const chipLayerStyle = useAnimatedStyle(() => {
    const cos = Math.abs(Math.cos(turn.value));
    const sin = Math.abs(Math.sin(turn.value));
    const width = (box.width * cos + box.height * sin) * turnScaleV.value;
    const height = (box.width * sin + box.height * cos) * turnScaleV.value;
    return {
      width,
      height,
      opacity: chipFade.value,
      transform: [
        { translateX: (box.width - width) / 2 },
        { translateY: (renderMaxHeight - height) / 2 },
      ],
    };
  }, [box.width, renderMaxHeight]);

  // No rotate swap, and no inset: the box IS the unrotated photo now (see
  // the geometry note above), so the drawing fills it and `turnStyle` is
  // the only thing that knows the photo is turned at all.
  const imgW = box.width;
  const imgH = box.height;
  const imgX = 0;
  const imgY = 0;

  // Crop-as-zoom-and-pan: box/imgW/imgH already reflect the CROPPED aspect
  // (EditorScreen.tsx pre-scales sourceWidth/sourceHeight by crop.width/
  // height before the rotate swap above), so rendering the full image at
  // fullW x fullH and letting the crop window clip it is equivalent to a
  // real crop without needing a native sub-rect API — see this component's
  // sibling in BeforeAfterSlider.tsx for the identical math applied to both
  // panes there.
  const fullW = crop ? imgW / crop.width : imgW;
  const fullH = crop ? imgH / crop.height : imgH;
  const fullX = crop ? imgX - crop.x * fullW : imgX;
  const fullY = crop ? imgY - crop.y * fullH : imgY;

  // Rendered as a sibling INSIDE styles.clip, not as an overlay from
  // EditorScreen.tsx one level up: the Canvas below is a GPU-composited
  // Skia surface, and a plain View layered on top of it from OUTSIDE this
  // component's own view hierarchy isn't guaranteed to actually paint above
  // it. Same duration.photoShrink/curve.emphasized pairing as the tray lift
  // it's paired with (EditorScreen.tsx) — one coordinated motion.
  const scrimStyle = useAnimatedStyle(() => ({
    opacity: withTiming(dimmed ? 1 : 0, {
      duration: duration.photoShrink,
      easing: curve.emphasized,
    }),
  }));

  // Pinch-to-zoom and drag-to-pan on the plain single-image view only — masking
  // has its own pan gesture (MaskCanvas) and comparing has BeforeAfterSlider's
  // own gestures, so zoom and pan are disabled here rather than fought with
  // either. The transform lives on this extra plain wrapper, NOT on styles.clip
  // itself: this file's own note above (radius + overflow + transform on the same
  // view) is a known Android bug, so clipping (styles.clip) and scaling/panning
  // (zoomContent) stay on separate views.
  const zoomEnabled = !masking && !comparing;
  const zoomScale = useSharedValue(1);
  const savedZoomScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);
  // Where the finger was when the pan activated, in WINDOW coordinates. The
  // delta is measured from here rather than taken from `e.translationX`,
  // which is not in the same space on both platforms once the gesture's own
  // view is inside a rotated parent — screenDeltaToCardSpace's header has
  // the whole story, and this is the bug it fixes.
  const panStartAbsX = useSharedValue(0);
  const panStartAbsY = useSharedValue(0);

  useEffect(() => {
    if (!zoomEnabled) {
      zoomScale.value = withTiming(1, { duration: duration.fade });
      savedZoomScale.value = 1;
      translateX.value = withTiming(0, { duration: duration.fade });
      translateY.value = withTiming(0, { duration: duration.fade });
      savedTranslateX.value = 0;
      savedTranslateY.value = 0;
    }
  }, [zoomEnabled, zoomScale, savedZoomScale, translateX, translateY, savedTranslateX, savedTranslateY]);

  const pinch = Gesture.Pinch()
    .enabled(zoomEnabled)
    .onStart(() => {
      'worklet';
      savedZoomScale.value = zoomScale.value;
    })
    .onUpdate((e) => {
      'worklet';
      const nextScale = Math.min(Math.max(savedZoomScale.value * e.scale, 1), MAX_ZOOM);
      zoomScale.value = nextScale;
      const clamped = clampPanOffset(translateX.value, translateY.value, box.width, box.height, nextScale);
      translateX.value = clamped.x;
      translateY.value = clamped.y;
    })
    .onEnd(() => {
      'worklet';
      savedZoomScale.value = zoomScale.value;
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      if (zoomScale.value <= 1.001) {
        translateX.value = withTiming(0, { duration: duration.fade });
        translateY.value = withTiming(0, { duration: duration.fade });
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
        translateX.value = withTiming(0, { duration: duration.fade });
        translateY.value = withTiming(0, { duration: duration.fade });
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    });

  const pan = Gesture.Pan()
    .enabled(zoomEnabled)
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
    })
    .onStart((e) => {
      'worklet';
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
      // Re-anchored at ACTIVATION, not at touch-down: activeOffset holds the
      // gesture back by 5px, and anchoring at touch-down would spend that
      // 5px as a jump the moment the pan starts.
      panStartAbsX.value = e.absoluteX;
      panStartAbsY.value = e.absoluteY;
    })
    .onUpdate((e) => {
      'worklet';
      if (zoomScale.value <= 1.001) return;
      // The finger moves across the window; the offset is written inside the
      // card's quarter turn and its fit scale. One conversion, shared with
      // BeforeAfterSlider, and correct on both platforms.
      const local = screenDeltaToCardSpace(
        e.absoluteX - panStartAbsX.value,
        e.absoluteY - panStartAbsY.value,
        turn.value,
        turnScaleV.value
      );
      const targetX = savedTranslateX.value + local.x;
      const targetY = savedTranslateY.value + local.y;
      const clamped = clampPanOffset(targetX, targetY, box.width, box.height, zoomScale.value);
      translateX.value = clamped.x;
      translateY.value = clamped.y;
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

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDelay(250)
    .maxDistance(16)
    .enabled(zoomEnabled)
    .onEnd(() => {
      'worklet';
      if (zoomScale.value > 1.05) {
        zoomScale.value = withTiming(1, { duration: duration.fade });
        translateX.value = withTiming(0, { duration: duration.fade });
        translateY.value = withTiming(0, { duration: duration.fade });
        savedZoomScale.value = 1;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      } else {
        const targetScale = 2.5;
        zoomScale.value = withTiming(targetScale, { duration: duration.fade });
        translateX.value = withTiming(0, { duration: duration.fade });
        translateY.value = withTiming(0, { duration: duration.fade });
        savedZoomScale.value = targetScale;
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
    });

  const composedGesture = Gesture.Simultaneous(pinch, pan, doubleTap);

  // The strokes arrive normalised against the DISPLAYED (already rotated)
  // stage, which is the space BrushMaskScreen painted them in and the space
  // EditorScreen denormalises them from. The overlay that replays them is
  // inside the card, which is upright and turned by `turnStyle`, so they
  // are handed over in the card's own space and the card's rotation puts
  // them back where they were painted.
  const cardStrokes = useMemo(
    () => strokesToBaseSpace(maskStrokes, rotate, box.width, box.height),
    [maskStrokes, rotate, box.width, box.height]
  );

  const zoomStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.value }, { translateY: translateY.value }, { scale: zoomScale.value }],
  }));

  return (
    <View style={[styles.frame, { paddingTop: topInset }]}>
      <Animated.View style={sizeMorphStyle}>
        {/* The FIXED anchor. Its size is the unrotated photo and it never
            changes; everything below reaches its on-screen size and angle
            through a transform instead. The turn rides inside the size morph
            and outside this box, so it rotates about the box's own centre —
            which `sizeMorphStyle`'s derivation already pins to the middle of
            the available height, whatever the box's dimensions are. No
            overflow clipping here: a turned card is wider than the box it is
            laid out in, and each card does its own corner rounding. */}
        <View style={[styles.anchor, { width: box.width, height: renderMaxHeight }]}>
          {showCompare ? (
            /* The compare view is NOT inside the turn. Its divider is a
               screen-space split — the band's edge is the line the user
               drags — and putting that inside the photo's rotation is
               exactly what stood the divider on its side at 90 and 270.
               It takes the turn as shared values instead and rotates its
               own two panes underneath its own overlay. */
                <BeforeAfterSlider
                  width={box.width}
                  height={box.height}
                  beforeUri={compareBeforeUri}
                  afterUri={imageUri}
                  afterColorMatrix={adjustColorMatrix}
                  beforeLabel={compareBeforeLabel}
                  afterLabel="AFTER"
                  displayWidth={displayBox.width}
                  displayHeight={displayBox.height}
                  rotate={rotate}
                  turn={turn}
                  turnScale={turnScaleV}
                  flipH={flipH}
                  flipV={flipV}
                  crop={crop}
                  dividerEnabled={dividerEnabled}
                  // Opens fully-after so mounting this the instant an edit
                  // happens looks exactly like the plain unedited photo it's
                  // replacing (neither corner tag shows at all until the
                  // divider is switched on) rather than jumping to some
                  // other split — reveal
                  // the original via long-press (peek, always available) or,
                  // once `dividerEnabled`, by dragging the divider from there.
                  initialCompare={0}
                />
          ) : (
            <Animated.View style={turnStyle}>
              <View style={[styles.box, { width: box.width, height: box.height }]}>
                <View style={styles.clip}>
                  <GestureDetector gesture={composedGesture}>
                  {/* `accessible` is gated on `!masking` deliberately: while
                    mask mode is on, MaskCanvas (a descendant) is the element
                    that must be focusable, and grouping it into this wrapper
                    would swallow it. Pinch-to-zoom and double-tap-to-zoom
                    have no screen-reader equivalent and are not advertised —
                    a double tap from a screen reader is an activation, not a
                    zoom. */}
                  <View
                    collapsable={false}
                    accessible={!masking}
                    accessibilityRole="image"
                    accessibilityLabel={masking ? undefined : hasMask ? `${versionLabel}, area selected` : versionLabel}
                    style={{ width: box.width, height: box.height }}
                  >
                    <Animated.View collapsable={false} style={[styles.zoomContent, zoomStyle]}>
                      <Canvas style={{ width: box.width, height: box.height }}>
                        {image && (
                          <Group
                            origin={{ x: box.width / 2, y: box.height / 2 }}
                            transform={[
                              { scaleX: flipH ? -1 : 1 },
                              { scaleY: flipV ? -1 : 1 },
                            ]}
                          >
                            <Group clip={Skia.XYWHRect(imgX, imgY, imgW, imgH)}>
                              <SkiaImage image={image} x={fullX} y={fullY} width={fullW} height={fullH} fit="contain">
                                <ColorMatrix matrix={adjustColorMatrix} />
                              </SkiaImage>
                            </Group>
                          </Group>
                        )}
                      </Canvas>

                      <MaskCanvas
                        width={box.width}
                        height={box.height}
                        masking={masking}
                        brushRadius={brushRadius}
                        erase={erase}
                        strokes={cardStrokes}
                        onStrokeComplete={onMaskStrokeComplete}
                      />
                    </Animated.View>
                  </View>
                  </GestureDetector>

                  {/* Always mounted (not `dimmed &&`) so it can fade back
                    out, not just pop away, once the photo grows back past
                    minPhotoHeight. Decorative only, and clipped to the same
                    rounded rect as the photo by sitting inside this exact
                    `styles.clip` parent. */}
                  <Animated.View
                    pointerEvents="none"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    style={[StyleSheet.absoluteFill, styles.scrim, scrimStyle]}
                  />
                </View>
              </View>
            </Animated.View>
          )}

          {/* The painted area and the scrim, drawn over the compare view as
            well as the plain one. BeforeAfterSlider renders no mask of its
            own, so while this lived only in the branch above, "has a mask"
            and "can compare" were mutually exclusive — EditorScreen resolved
            that by refusing to compare at all once an area was selected,
            which meant the two things you most want side by side (what the
            edit will change, and what it changed last time) could never be
            on screen together.

            On its own card because these two DO belong to the photo — a
            painted area is part of the picture and turns with it, unlike the
            divider above — so they ride the same `turnStyle` the compare
            panes do, and stay lined up with them for free. */}
          {showCompare && (
            <Animated.View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.overlayCard,
                { width: box.width, height: box.height, top: (renderMaxHeight - box.height) / 2 },
                turnStyle,
              ]}
            >
              <View style={styles.clip}>
                {maskStrokes.length > 0 && (
                  <MaskCanvas
                    width={box.width}
                    height={box.height}
                    masking={false}
                    brushRadius={brushRadius}
                    erase={false}
                    strokes={cardStrokes}
                    onStrokeComplete={NOOP}
                  />
                )}
                <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, scrimStyle]} />
              </View>
            </Animated.View>
          )}
        </View>

        {/* THE CHIP LAYER, and the reason it is out here rather than inside
            `styles.box` where it used to be: everything inside that box is
            turned by `turnStyle`, and a version chip rotated 90 degrees is a
            sideways 9px label. Out here it stays upright, and
            `chipLayerStyle` gives it the turning photo's own bounding box to
            pin its corners to — the same two shared values the photo is
            drawn from, so the two can never disagree about where an edge is.
            `box-none` so the "Area" chip below is still pressable while the
            empty space either side of it is not. */}
        <Animated.View pointerEvents="box-none" style={[styles.chipLayer, chipLayerStyle]}>
          {/* Hidden while comparing: this chip sits at nearly the same
            top-left offset as BeforeAfterSlider's own beforeLabel tag
            (stageLayout.radius vs that component's flat 12), so showing
            both at once looks like ONE stuck "ORIGINAL" tag that never
            fades — BeforeAfterSlider's own BEFORE/AFTER/ORIGINAL tags
            already say everything this chip would, contextually. */}
          {!showCompare && (
            // Exactly one element announces the version at a time: normally
            // the photo element above has folded `versionLabel` into its own
            // name, so this chip is redundant and stays out of the reading
            // order — but while masking, that element is not accessible (see
            // its comment), and this chip becomes the only thing that can
            // carry it.
            <Animated.View
              pointerEvents="none"
              accessible={masking}
              accessibilityLabel={masking ? versionLabel : undefined}
              accessibilityElementsHidden={!masking}
              importantForAccessibility={masking ? 'yes' : 'no-hide-descendants'}
              style={[styles.versionChip, chipCounterStyle]}
            >
              {Platform.OS === 'ios' ? (
                <BlurView intensity={25} tint="dark" style={StyleSheet.absoluteFill} />
              ) : (
                <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.chipGlass }]} />
              )}
              <AppText variant="versionMeta" color={colors.bone}>
                {versionLabel}
              </AppText>
            </Animated.View>
          )}

          {hasMask &&
            (onClearMask ? (
              // design_handoff_brush_mask_edit_flow's "Area ✕" chip: a quick
              // clear that doesn't require re-opening the brush mode. "Area
              // selected" is already in the photo element's name when not
              // masking (and in MaskCanvas's own name when masking), so this
              // control's own accessibilityLabel only needs to add the action.
              <AnimatedPressable
                accessibilityRole="button"
                accessibilityLabel="Clear selected area"
                accessibilityHint="Removes the painted area so the edit applies to the whole photo"
                hitSlop={6}
                onPress={onClearMask}
                style={[styles.maskChip, chipCounterStyle]}
              >
                <AppText variant="versionChip" color={colors.emberInk}>
                  Area
                </AppText>
                <CloseIcon size={10} color={colors.emberInk} strokeWidth={2} />
              </AnimatedPressable>
            ) : (
              <Animated.View
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[styles.maskChip, chipCounterStyle]}
              >
                <AppText variant="versionChip" color={colors.emberInk}>
                  AREA SELECTED
                </AppText>
              </Animated.View>
            ))}

          {overlay}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    flex: 1,
    alignItems: 'center',
    // flex-start is the ANCHOR, not the final position: the photo is still
    // centred in the space the chrome leaves it, by the animated translateY
    // in sizeMorphStyle. Yoga only has to put the box somewhere fixed and
    // predictable for that transform to measure from. `justifyContent:
    // center` cannot be that anchor — it resolves against this frame's own
    // height, which the prompt tray animates from the UI thread on a
    // different clock, so the photo's position became a second, competing
    // animation and a resize that should have changed only its SIZE threw
    // it sideways and down for a few frames.
    justifyContent: 'flex-start',
    paddingHorizontal: stageLayout.padH,
    // Not load-bearing for position any more — maxHeight already reserves
    // this gap (stageLayout.ts subtracts stage.padV). Kept as the backstop
    // that keeps an over-large box off the tray rather than under it.
    paddingBottom: stageLayout.padV,
  },
  box: {
    borderRadius: stageLayout.radius, // 16
    boxShadow: shadow.photoStage,
    backgroundColor: colors.photoBox,
  } as ViewStyle,
  clip: {
    flex: 1,
    borderRadius: stageLayout.radius,
    overflow: 'hidden',
  },
  scrim: {
    backgroundColor: colors.scrim,
  },
  // Pinned to the laid-out box's top-left corner; `chipLayerStyle` gives it
  // its size and re-centres it on the photo's own bounding box every frame.
  // Fixed height, and the photo centred in it by Yoga rather than by the
  // animated offset — see targetOffsetY. A crop resizes what is inside this;
  // it never resizes this.
  anchor: {
    justifyContent: 'center',
  },
  chipLayer: {
    position: 'absolute',
    top: 0,
    left: 0,
  },
  // The mask/scrim card, laid out on the anchor and turned with the photo.
  // Centred in the anchor the same way the photo is, since the anchor is
  // taller than the box whenever a crop is narrower than the stage.
  overlayCard: {
    position: 'absolute',
    left: 0,
    alignSelf: 'center',
  },
  // Plain — no radius, no overflow — specifically so the pinch-zoom
  // transform (applied here) never shares a view with styles.clip's own
  // radius + overflow:hidden. Clipping still happens (clip is its parent),
  // scaling doesn't touch clip itself.
  zoomContent: {
    flex: 1,
  },
  versionChip: {
    position: 'absolute',
    // top/left = the CLIP corner radius (not a smaller arbitrary inset):
    // a badge offset by (r,r) from a corner rounded to radius r sits at
    // distance r*sqrt(2) from that corner, always outside the r-radius
    // arc — the only inset that guarantees clearing the rounded clip
    // regardless of platform-specific corner-clip antialiasing. The
    // previous flat 12px was inside that margin (12 < 16 clip radius,
    // distance ~16.97 vs the 16px cut — under 1px of clearance), which
    // iOS's clipping happened to round in the badge's favor but Android's
    // didn't, chopping off this chip's left/top corner and edge.
    top: stageLayout.radius,
    left: stageLayout.radius,
    // The counter-scale (chipCounterStyle) has to pivot on the corner the
    // chip is pinned to, not on the chip's middle — about the middle it
    // would drift diagonally out of the box as the photo shrinks.
    transformOrigin: 'top left',
    borderRadius: radii.sm, // 8
    paddingHorizontal: 8,
    paddingVertical: 4,
    overflow: 'hidden',
  },
  maskChip: {
    position: 'absolute',
    // Same corner-clip clearance reasoning as versionChip above.
    top: stageLayout.radius,
    right: stageLayout.radius,
    transformOrigin: 'top right', // see versionChip

    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: colors.emberChip,
    borderRadius: radii.pill,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
});
