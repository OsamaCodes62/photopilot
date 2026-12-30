// mobile/src/imaging/CropScreen.tsx
//
// The interactive crop — "1:1, but THAT part of the photo", and "the whole
// frame, but zoomed in". Presented the way BrushMaskScreen.tsx is, and for
// the same reasons: a full-screen mode rather than a sheet, cross-faded in
// over the editor by EditorScreen.tsx (which keeps the header/stage/tray
// mounted underneath so the transition is a cross-fade onto the same visible
// photo, not a hard cut), with a draft/commit split — Cancel simply never
// calls onDone, so there is nothing to revert.
//
// ── Why the frame is fixed and the photo moves ────────────────────────────
//
// The alternative — a rectangle with draggable corner handles — reshapes the
// frame on every touch sample. Every frame of the drag is a new layout, the
// handles are 20pt targets under a 40pt thumb, and in THIS app it would also
// re-fire PhotoStage's box-reshape animation continuously. A fixed frame with
// the photo moving under it has none of that: nothing re-measures, the touch
// target is the whole photo, and the only state that changes during a gesture
// is two offsets and a scale.
//
// ── Why the draft never reaches the store until Done ──────────────────────
//
// project.geometry.crop is read by PhotoStage, which animates a box reshape
// (cropFade + sizeMorph) every time it changes, because a new crop usually
// means a new stage aspect. Writing the rect live would run that animation on
// every touch sample — the photo strobing while you drag, which is exactly
// the failure the fixed frame was chosen to avoid. So the gesture lives in
// SharedValues here and the rect is computed and committed exactly once, in
// handleDone.
//
// ── Why the Skia image is driven by animated props, not a View transform ──
//
// BeforeAfterSlider.tsx zooms by wrapping its Canvas in an Animated.View and
// scaling that, which rasterises at 1x and scales the bitmap up. Fine for a
// glance at a detail; not fine here, where the whole job is judging framing
// at up to 8x. Passing SharedValues straight to <SkiaImage>'s x/y/width/
// height re-records the picture on the UI thread at native resolution instead
// (the mechanism BeforeAfterSlider's own header documents), so the photo
// stays sharp all the way in and still never touches the JS thread.
//
// The crop the user aims at is in the DISPLAYED photo's coordinates — already
// flipped and turned. What gets stored is in the SOURCE's. cropGeometry.ts
// owns that conversion and is where the tests are; this file cannot be
// mounted in Jest at all (jest-expo's Skia mock has no loaded CanvasKit),
// same as PhotoStage.tsx and BrushMaskScreen.tsx.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Canvas, ColorMatrix, Group, Image as SkiaImage, useImage } from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withTiming } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { colors, radii, white } from '../design';
import { curve, duration } from '../design/motion';
import { AppText } from '../design/components/AppText';
import { TextButton } from '../design/components/TextButton';
import { PRESET_ASPECT, PRESET_ORDER } from '../domain/cropPresets';
import type { CropPresetKey } from '../domain/cropPresets';
import type { NormalisedRect } from '../domain/types';
import {
  clampPan,
  computeFrame,
  coverScale,
  displayedRectToFrame,
  displayedRectToSource,
  frameToDisplayedRect,
  isFullFrame,
  MAX_CROP_ZOOM,
  pinchAnchoredPan,
  sourceRectToDisplayed,
} from './cropGeometry';

const HEADER_HEIGHT = 48;
/** How close the frame may come to the edge of the screen. The photo itself
 *  is drawn across the WHOLE stage and dimmed outside the frame, so this
 *  margin is what guarantees a strip of the discarded photo stays visible on
 *  every side — a cropper that shows only the selection makes you guess at
 *  what you are cutting off. */
const STAGE_MARGIN = 20;

const PRESET_LABEL: Record<CropPresetKey, string> = {
  free: 'Original',
  square: '1:1',
  portrait: '4:5',
  landscape: '16:9',
  story: '9:16',
};

interface CropScreenProps {
  imageUri: string;
  /** The DECODED photo's pixel size is read off the image itself; these are
   *  the project's own numbers, used only until it has decoded. */
  sourceWidth: number;
  sourceHeight: number;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  /** The crop already in force, if any — reopening crop puts you back where
   *  you left off rather than in the middle of the photo. */
  crop: NormalisedRect | null;
  adjustColorMatrix: SharedValue<number[]>;
  onDone: (crop: NormalisedRect | null) => void;
  onCancel: () => void;
}

export function CropScreen({
  imageUri,
  sourceWidth,
  sourceHeight,
  rotate,
  flipH,
  flipV,
  crop,
  adjustColorMatrix,
  onDone,
  onCancel,
}: CropScreenProps) {
  const insets = useSafeAreaInsets();
  const image = useImage(imageUri);
  const [stage, setStage] = useState({ width: 0, height: 0 });

  // Which ratio the frame is at. Seeded from the crop in force: a stored rect
  // whose aspect matches a preset reopens on that preset, so the strip agrees
  // with what is on screen.
  const [preset, setPreset] = useState<CropPresetKey>(() => matchPreset(crop, sourceWidth, sourceHeight, rotate));

  const isQuarterTurned = rotate === 90 || rotate === 270;
  // The photo AS DISPLAYED — the axes the user is actually aiming along.
  const displayed = useMemo(() => {
    const w = image?.width() ?? sourceWidth;
    const h = image?.height() ?? sourceHeight;
    return { width: isQuarterTurned ? h : w, height: isQuarterTurned ? w : h };
  }, [image, sourceWidth, sourceHeight, isQuarterTurned]);

  const available = useMemo(
    () => ({
      width: Math.max(0, stage.width - STAGE_MARGIN * 2),
      height: Math.max(0, stage.height - STAGE_MARGIN * 2),
    }),
    [stage]
  );
  const displayedAspect = displayed.height > 0 ? displayed.width / displayed.height : 1;
  const frame = useMemo(
    () => computeFrame(available, PRESET_ASPECT[preset], displayedAspect),
    [available, preset, displayedAspect]
  );

  // The gesture. Three SharedValues and nothing else — no React state is
  // written while a finger is down.
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  // Where the pinch started, in the stage's own coordinates. The photo is
  // anchored to this point for the whole gesture: pinching about the stage's
  // centre instead (which is what this did first) drags the picture out from
  // under the fingers holding it, and reads on a recording as the photo
  // jumping to somewhere else.
  const focalStartX = useSharedValue(0);
  const focalStartY = useSharedValue(0);
  // Window coordinates at pan start. Nothing above this screen carries a
  // transform, so `e.translationX` would agree here today — but it only
  // agrees by accident of the tree, and it is exactly what put a turned
  // photo's pan on the wrong axis in PhotoStage (see
  // stageGeometry.ts's screenDeltaToCardSpace). A window delta is right
  // whatever anyone wraps this in later.
  const panStartAbsX = useSharedValue(0);
  const panStartAbsY = useSharedValue(0);
  // Plain numbers for the worklets to close over: reading a React value
  // inside a gesture callback captures whatever it was when the handler was
  // built, so the clamp has to be given the current geometry explicitly.
  const minScale = coverScale(displayed, frame);
  const frameW = frame.width;
  const frameH = frame.height;
  const dispW = displayed.width;
  const dispH = displayed.height;

  // Re-seed whenever the frame changes shape — a new ratio, the first layout,
  // or the photo finishing its decode.
  //
  // `seeded` is a ref rather than a sentinel value read out of the shared
  // values, because there isn't one: `scale` starts at a perfectly plausible
  // 1 and `tx`/`ty` at a perfectly plausible 0, so "has this been seeded
  // yet" is not a question the gesture state can answer about itself. An
  // earlier version tried, and the effect took the ratio-change branch on
  // its very first run — which silently meant reopening Crop always dropped
  // you in the middle of the photo instead of on the crop you already had.
  const seeded = useRef(false);
  const reseedKey = `${frameW}x${frameH}x${dispW}x${dispH}`;
  useEffect(() => {
    // Nothing is seeded until the photo has decoded, and nothing is drawn
    // before then either (`ready`). Seeding earlier looks harmless and is
    // not: until the decode lands, `displayed` falls back to the PROJECT's
    // source dimensions, while the file actually being drawn is the stage
    // derivative at a different pixel count. The first seed would be in one
    // set of units and the decode would then arrive as a "ratio change" in
    // another — a scale computed against 4000px re-read as though it were
    // against 1800 — and the photo would jump the moment it appeared.
    if (!image) return;
    if (frameW <= 0 || dispW <= 0) return;
    const base = coverScale({ width: dispW, height: dispH }, { width: frameW, height: frameH });

    if (!seeded.current) {
      // First seed: the crop already in force, or dead centre if there is none.
      const seedRect = crop ? sourceRectToDisplayed(crop, rotate, flipH, flipV) : null;
      if (seedRect) {
        const seed = displayedRectToFrame(
          seedRect,
          { width: dispW, height: dispH },
          { width: frameW, height: frameH }
        );
        scale.value = Math.max(seed.drawnScale, base);
        const clamped = clampPan(
          seed.translateX,
          seed.translateY,
          { width: dispW * scale.value, height: dispH * scale.value },
          { width: frameW, height: frameH }
        );
        tx.value = clamped.x;
        ty.value = clamped.y;
      } else {
        scale.value = base;
        tx.value = 0;
        ty.value = 0;
      }
      seeded.current = true;
    } else {
      // A ratio change. Keep the zoom (raised to the new cover minimum if the
      // new frame needs more) and the point the frame was centred on, so
      // trying ratios out is trying ratios out rather than starting over.
      const centreX = scale.value > 0 ? tx.value / scale.value : 0;
      const centreY = scale.value > 0 ? ty.value / scale.value : 0;
      const next = Math.max(scale.value, base);
      scale.value = next;
      const clamped = clampPan(
        centreX * next,
        centreY * next,
        { width: dispW * next, height: dispH * next },
        { width: frameW, height: frameH }
      );
      tx.value = clamped.x;
      ty.value = clamped.y;
    }
    savedScale.value = scale.value;
    savedTx.value = tx.value;
    savedTy.value = ty.value;
    // `reseedKey` is the dependency that actually changes; the shared values
    // are stable refs, and crop/rotate/flip are read once, at the first seed,
    // and cannot change while this mode is mounted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reseedKey, image]);

  const pinch = Gesture.Pinch()
    .onStart((e) => {
      savedScale.value = scale.value;
      savedTx.value = tx.value;
      savedTy.value = ty.value;
      focalStartX.value = e.focalX;
      focalStartY.value = e.focalY;
    })
    .onUpdate((e) => {
      const next = Math.min(Math.max(savedScale.value * e.scale, minScale), minScale * MAX_CROP_ZOOM);
      const ratio = savedScale.value > 0 ? next / savedScale.value : 1;

      // Keep the photo point that was under the fingers at the start of the
      // pinch under them still. The photo's centre sits at the stage centre
      // plus t, so a point at screen offset f from the stage centre is at
      // photo offset (f - t)/s; holding it fixed while s becomes s' gives
      // t' = f - (f - t) * (s'/s).
      const anchored = pinchAnchoredPan(
        focalStartX.value - centreX,
        focalStartY.value - centreY,
        savedTx.value,
        savedTy.value,
        ratio
      );

      // ...and let the fingers carry the photo with them, so a two-finger
      // gesture zooms and repositions in one movement instead of needing a
      // separate drag afterwards.
      const clamped = clampPan(
        anchored.x + (e.focalX - focalStartX.value),
        anchored.y + (e.focalY - focalStartY.value),
        { width: dispW * next, height: dispH * next },
        { width: frameW, height: frameH }
      );
      scale.value = next;
      tx.value = clamped.x;
      ty.value = clamped.y;
    })
    .onEnd(() => {
      savedScale.value = scale.value;
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    });

  const pan = Gesture.Pan()
    // ONE finger, and only after 5px of travel. Both matter, and their
    // absence is the other half of the jump this screen had.
    //
    // Without maxPointers, a two-finger pinch also drives this handler, and
    // the two of them write tx/ty in the same frame from different baselines.
    // Worse, the pan's reference point is the AVERAGE of the pointers: put a
    // second finger down, or lift one, and that average teleports across the
    // gap between the fingers, taking the photo with it. (RNGH compensates
    // for exactly this inside `translationX` — but not inside `absoluteX`,
    // which is what this reads, for the platform reason in
    // stageGeometry.ts's screenDeltaToCardSpace.) PhotoStage and
    // BeforeAfterSlider both constrain their pans the same way, for the same
    // reason; this screen was the one that did not.
    .minPointers(1)
    .maxPointers(1)
    .activeOffsetX([-5, 5])
    .activeOffsetY([-5, 5])
    .onStart((e) => {
      savedTx.value = tx.value;
      savedTy.value = ty.value;
      panStartAbsX.value = e.absoluteX;
      panStartAbsY.value = e.absoluteY;
    })
    .onUpdate((e) => {
      const clamped = clampPan(
        savedTx.value + (e.absoluteX - panStartAbsX.value),
        savedTy.value + (e.absoluteY - panStartAbsY.value),
        { width: dispW * scale.value, height: dispH * scale.value },
        { width: frameW, height: frameH }
      );
      tx.value = clamped.x;
      ty.value = clamped.y;
    })
    .onEnd(() => {
      savedTx.value = tx.value;
      savedTy.value = ty.value;
    });

  const gesture = Gesture.Simultaneous(pinch, pan);

  // The photo's rect inside the Canvas, recomputed on the UI thread. The
  // Canvas is the whole stage and the frame is centred in it, so the photo's
  // top-left is the frame's centre minus half the drawn size, plus the pan.
  const centreX = stage.width / 2;
  const centreY = stage.height / 2;
  const imageX = useDerivedValue(() => centreX - (dispW * scale.value) / 2 + tx.value);
  const imageY = useDerivedValue(() => centreY - (dispH * scale.value) / 2 + ty.value);
  const imageW = useDerivedValue(() => dispW * scale.value);
  const imageH = useDerivedValue(() => dispH * scale.value);

  // The photo is drawn unrotated at dispW x dispH and the whole GROUP is
  // turned, exactly as PhotoStage.tsx and BeforeAfterSlider.tsx do it — crop
  // the print, then flip and turn it. A quarter turn makes the drawn box
  // dispH x dispW, which is why `displayed` was swapped above.
  const groupTransform = useMemo(
    () => [{ scaleX: flipH ? -1 : 1 }, { scaleY: flipV ? -1 : 1 }, { rotate: (rotate * Math.PI) / 180 }],
    [flipH, flipV, rotate]
  );
  const groupOrigin = useDerivedValue(() => ({
    x: imageX.value + imageW.value / 2,
    y: imageY.value + imageH.value / 2,
  }));
  // The unrotated draw size: the group's rotation turns this into `displayed`.
  const drawW = useDerivedValue(() => (isQuarterTurned ? imageH.value : imageW.value));
  const drawH = useDerivedValue(() => (isQuarterTurned ? imageW.value : imageH.value));
  const drawX = useDerivedValue(() => groupOrigin.value.x - drawW.value / 2);
  const drawY = useDerivedValue(() => groupOrigin.value.y - drawH.value / 2);

  const appear = useSharedValue(0);
  useEffect(() => {
    appear.value = withTiming(1, { duration: duration.fade, easing: curve.emphasized });
  }, [appear]);
  const photoStyle = useAnimatedStyle(() => ({ opacity: appear.value }));

  const handleDone = useCallback(() => {
    if (frameW <= 0 || dispW <= 0) {
      onCancel();
      return;
    }
    const rect = frameToDisplayedRect({
      displayed: { width: dispW, height: dispH },
      frame: { width: frameW, height: frameH },
      drawnScale: scale.value,
      translateX: tx.value,
      translateY: ty.value,
    });
    // Selecting the whole photo is not a crop. Storing it as one would leave
    // Reset lit and `hasEdits` true for a photo nobody cropped.
    onDone(isFullFrame(rect) ? null : displayedRectToSource(rect, rotate, flipH, flipV));
  }, [frameW, frameH, dispW, dispH, scale, tx, ty, rotate, flipH, flipV, onDone, onCancel]);

  const onStageLayout = useCallback((e: LayoutChangeEvent) => {
    setStage({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });
  }, []);

  const ready = stage.width > 0 && frameW > 0 && image !== null;

  return (
    <View style={styles.root}>
      <View style={{ paddingTop: insets.top }}>
        <View style={styles.header}>
          <TextButton
            label="Cancel"
            variant="row"
            color={colors.boneSecondary}
            accessibilityHint="Leaves the crop unchanged and returns to the editor"
            onPress={onCancel}
          />
          <AppText variant="creditPill" color={colors.boneSecondary}>
            CROP
          </AppText>
          <TextButton
            label="Done"
            variant="row"
            color={colors.ember}
            accessibilityHint="Keeps this crop and returns to the editor"
            onPress={handleDone}
          />
        </View>
      </View>

      <View style={styles.stageArea} onLayout={onStageLayout}>
        <GestureDetector gesture={gesture}>
          <View
            style={StyleSheet.absoluteFill}
            // Deliberately NOT accessibilityRole="adjustable": that promises
            // increment/decrement actions, and there are none to give — the
            // frame is positioned by dragging the photo, which has no
            // sensible discrete step. Claiming the role and then ignoring the
            // actions is worse than not claiming it. The ratio strip below is
            // fully reachable, so a screen-reader user can still choose a
            // shape and get the centred crop; aiming it is a gap, and an
            // honest one.
            accessible={false}
            accessibilityLabel="Photo being cropped"
          >
            <Animated.View style={[StyleSheet.absoluteFill, photoStyle]} pointerEvents="none">
              {ready && (
                <Canvas style={{ width: stage.width, height: stage.height }}>
                  <Group origin={groupOrigin} transform={groupTransform}>
                    <SkiaImage image={image} x={drawX} y={drawY} width={drawW} height={drawH} fit="fill">
                      <ColorMatrix matrix={adjustColorMatrix} />
                    </SkiaImage>
                  </Group>
                </Canvas>
              )}
            </Animated.View>

            {/* The dim is four bands around a fixed rectangle rather than a
                mask with a hole in it. The frame never moves, so the bands
                are plain static views — no per-frame clip, nothing for the
                gesture to fight with, and the photo outside the selection
                stays visible so you can see what you are cutting off. */}
            {ready && <FrameOverlay stage={stage} frame={frame} />}
          </View>
        </GestureDetector>
      </View>

      <View style={[styles.bottom, { paddingBottom: 12 + insets.bottom }]}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.ratioStrip}
          accessibilityRole="radiogroup"
          accessibilityLabel="Crop ratio"
        >
          {PRESET_ORDER.map((key) => {
            const selected = key === preset;
            return (
              <Pressable
                key={key}
                accessibilityRole="radio"
                accessibilityLabel={PRESET_LABEL[key]}
                accessibilityHint="Sets the shape of the crop frame"
                accessibilityState={{ selected }}
                style={[styles.chip, selected && styles.chipSelected]}
                onPress={() => setPreset(key)}
              >
                <AppText variant="chip" color={selected ? colors.ember : colors.bone}>
                  {PRESET_LABEL[key]}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
}

function FrameOverlay({ stage, frame }: { stage: { width: number; height: number }; frame: { width: number; height: number } }) {
  const left = (stage.width - frame.width) / 2;
  const top = (stage.height - frame.height) / 2;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <View style={[styles.dim, { left: 0, right: 0, top: 0, height: top }]} />
      <View style={[styles.dim, { left: 0, right: 0, top: top + frame.height, bottom: 0 }]} />
      <View style={[styles.dim, { left: 0, width: left, top, height: frame.height }]} />
      <View style={[styles.dim, { right: 0, width: left, top, height: frame.height }]} />
      <View style={[styles.frame, { left, top, width: frame.width, height: frame.height }]}>
        {/* Rule of thirds. Drawn only inside the frame, hairline, and low
            enough in contrast that it guides without competing with the
            photograph. */}
        <View style={[styles.gridLine, { left: frame.width / 3, top: 0, bottom: 0, width: StyleSheet.hairlineWidth }]} />
        <View style={[styles.gridLine, { left: (frame.width * 2) / 3, top: 0, bottom: 0, width: StyleSheet.hairlineWidth }]} />
        <View style={[styles.gridLine, { top: frame.height / 3, left: 0, right: 0, height: StyleSheet.hairlineWidth }]} />
        <View style={[styles.gridLine, { top: (frame.height * 2) / 3, left: 0, right: 0, height: StyleSheet.hairlineWidth }]} />
      </View>
    </View>
  );
}

/** Which ratio chip to open on. A stored rect carries no preset with it —
 *  only an aspect — so the strip is re-derived from the shape the rect
 *  actually selects, on screen, at the current rotation. */
function matchPreset(
  crop: NormalisedRect | null,
  sourceWidth: number,
  sourceHeight: number,
  rotate: 0 | 90 | 180 | 270
): CropPresetKey {
  if (!crop || sourceWidth <= 0 || sourceHeight <= 0) return 'free';
  const isQuarterTurned = rotate === 90 || rotate === 270;
  const w = (isQuarterTurned ? crop.height : crop.width) * (isQuarterTurned ? sourceHeight : sourceWidth);
  const h = (isQuarterTurned ? crop.width : crop.height) * (isQuarterTurned ? sourceWidth : sourceHeight);
  if (h <= 0) return 'free';
  const aspect = w / h;
  let best: CropPresetKey = 'free';
  let bestError = 0.02; // 2% — tight enough not to claim a ratio the user never chose
  for (const key of PRESET_ORDER) {
    const target = PRESET_ASPECT[key];
    if (target === null) continue;
    const error = Math.abs(aspect - target) / target;
    if (error < bestError) {
      bestError = error;
      best = key;
    }
  }
  return best;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  header: {
    height: HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  stageArea: {
    flex: 1,
  },
  dim: {
    position: 'absolute',
    backgroundColor: 'rgba(16,15,14,0.72)',
  },
  frame: {
    position: 'absolute',
    borderWidth: 1,
    borderColor: white(0.9),
  },
  gridLine: {
    position: 'absolute',
    backgroundColor: white(0.28),
  },
  bottom: {
    paddingTop: 14,
  },
  ratioStrip: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 18,
  },
  chip: {
    height: 38,
    minWidth: 62,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: white(0.06),
  },
  chipSelected: {
    backgroundColor: colors.emberBrush,
  },
});
