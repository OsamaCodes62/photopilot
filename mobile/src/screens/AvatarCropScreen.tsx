// mobile/src/screens/AvatarCropScreen.tsx
//
// Framing the profile photo: every route onto the avatar — Take photo,
// Choose from library, and a generated result's "Set as profile photo" —
// comes through here, so the person decides what the circle shows instead
// of a guess deciding it for them (Design/design_handoff_profile 4c / 4d2:
// "crop to circle").
//
// The model is the editor's own crop (imaging/CropScreen.tsx): the circle is
// FIXED and the photo moves under it — drag to position, pinch (or − / +)
// to zoom, double-tap to zoom in or back out, a quarter-turn button, and
// Reset. The maths is imaging/cropGeometry.ts, already tested there: the
// photo may never be smaller than the circle (`coverScale`) nor dragged so
// far that the circle leaves it (`clampPan`), and a pinch zooms about the
// fingers (`pinchAnchoredPan`). Nothing reaches React while a finger is
// down; the window is read once, on "Use photo".
//
// A generated result opens with the portrait rule's framing
// (domain/avatarCrop.ts, the face high in a 3:4 frame) — a starting point,
// which the person then adjusts. "Use photo" leaves at once: the crop and
// upload continue with the new photo already showing on Profile, and a
// toast says when it is saved.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image as RNImage, Pressable, StyleSheet, Text, View } from 'react-native';
import type { LayoutChangeEvent } from 'react-native';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Path } from 'react-native-svg';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors } from '../design';
import { curve } from '../design/motion';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { RotateIcon } from '../design/icons/rotate';
import { P, PT } from '../design/profile/tokens';
import { clampPan, coverScale, displayedRectToFrame, frameToDisplayedRect, pinchAnchoredPan } from '../imaging/cropGeometry';
import type { Size } from '../imaging/cropGeometry';
import { initialAvatarRect } from '../domain/avatarCrop';
import { setAvatarFromUri } from '../commerce/profile';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'AvatarCrop'>;
type Turn = 0 | 90 | 180 | 270;

/** How far in past "just covers the circle" the photo can go. A profile
 *  photo is 512px; beyond ~6x of a phone photo there is nothing left to
 *  frame but blur. */
const MAX_ZOOM = 6;
const STEP_ZOOM = 1.4;
const CIRCLE_INSET = 24;
const SETTLE = { duration: 220, easing: curve.emphasized };

export function AvatarCropScreen({ route, navigation }: Props) {
  const { uri, bias = 'center', returnTo } = route.params;
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<Size | null>(
    route.params.width && route.params.height ? { width: route.params.width, height: route.params.height } : null
  );
  const [stage, setStage] = useState<Size | null>(null);
  const [turn, setTurn] = useState<Turn>(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (source) return;
    RNImage.getSize(
      uri,
      (width, height) => setSource({ width, height }),
      () => setFailed(true)
    );
  }, [source, uri]);

  const diameter = stage ? Math.max(0, Math.min(stage.width, stage.height) - CIRCLE_INSET * 2) : 0;
  const frame = useMemo<Size>(() => ({ width: diameter, height: diameter }), [diameter]);
  // The picture as it is shown: a quarter turn swaps its sides.
  const displayed = useMemo<Size | null>(
    () => (source ? (turn % 180 ? { width: source.height, height: source.width } : source) : null),
    [source, turn]
  );
  const minScale = displayed && diameter > 0 ? coverScale(displayed, frame) : 1;

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);

  /** Back to the opening frame for the current turn. */
  const reset = useCallback(
    (animated: boolean) => {
      if (!displayed || diameter <= 0) return;
      const start = displayedRectToFrame(
        // The portrait rule only means something the right way up.
        initialAvatarRect(displayed.width, displayed.height, turn === 0 ? bias : 'center'),
        displayed,
        frame
      );
      const set = (v: { value: number }, to: number) => {
        v.value = animated ? withTiming(to, SETTLE) : to;
      };
      set(scale, start.drawnScale);
      set(tx, start.translateX);
      set(ty, start.translateY);
    },
    [bias, diameter, displayed, frame, scale, turn, tx, ty]
  );

  useEffect(() => reset(false), [reset]);

  const cx = (stage?.width ?? 0) / 2;
  const cy = (stage?.height ?? 0) / 2;
  const dw = displayed?.width ?? 0;
  const dh = displayed?.height ?? 0;
  const maxScale = minScale * MAX_ZOOM;

  /** Zoom to `next` about a point given relative to the circle's centre,
   *  keeping the circle covered. Worklet: gestures call it on the UI thread. */
  const zoomAbout = (next: number, fx: number, fy: number, animated: boolean) => {
    'worklet';
    const target = Math.min(Math.max(next, minScale), maxScale);
    const moved = pinchAnchoredPan(fx, fy, tx.value, ty.value, target / scale.value);
    const clamped = clampPan(moved.x, moved.y, { width: dw * target, height: dh * target }, frame);
    if (animated) {
      scale.value = withTiming(target, SETTLE);
      tx.value = withTiming(clamped.x, SETTLE);
      ty.value = withTiming(clamped.y, SETTLE);
    } else {
      scale.value = target;
      tx.value = clamped.x;
      ty.value = clamped.y;
    }
  };

  const pan = Gesture.Pan()
    .averageTouches(true)
    .onChange((e) => {
      const next = clampPan(
        tx.value + e.changeX,
        ty.value + e.changeY,
        { width: dw * scale.value, height: dh * scale.value },
        frame
      );
      tx.value = next.x;
      ty.value = next.y;
    });

  const pinch = Gesture.Pinch().onChange((e) => {
    zoomAbout(scale.value * e.scaleChange, e.focalX - cx, e.focalY - cy, false);
  });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e) => {
      if (scale.value > minScale * 1.05) zoomAbout(minScale, 0, 0, true);
      else zoomAbout(minScale * 2.5, e.x - cx, e.y - cy, true);
    });

  const gesture = Gesture.Simultaneous(pan, pinch, doubleTap);

  // The un-turned picture, sized at the current scale, centred on the
  // circle plus the pan, and turned about its own centre — which is what
  // makes its on-screen extent `displayed * scale`.
  const sw = source?.width ?? 0;
  const sh = source?.height ?? 0;
  const imageStyle = useAnimatedStyle(() => ({
    width: sw * scale.value,
    height: sh * scale.value,
    left: cx + tx.value - (sw * scale.value) / 2,
    top: cy + ty.value - (sh * scale.value) / 2,
    transform: [{ rotate: `${turn}deg` }],
  }));

  const onStageLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (!stage || stage.width !== width || stage.height !== height) setStage({ width, height });
  };

  const leave = () => {
    if (returnTo === 'profile') navigation.popTo('Tabs', { screen: 'Profile' });
    else navigation.goBack();
  };

  const usePhoto = () => {
    if (!displayed || diameter <= 0) return;
    const rect = frameToDisplayedRect({
      displayed,
      frame,
      drawnScale: scale.value,
      translateX: tx.value,
      translateY: ty.value,
    });
    const toast = useToastStore.getState();
    void setAvatarFromUri(uri, {
      rect,
      rotation: turn,
      // Only true of the picture before any turn; after one, the
      // manipulator measures the turned file itself.
      ...(turn === 0 && source ? { width: source.width, height: source.height } : {}),
    })
      .then(() => toast.show('Profile photo updated'))
      .catch((e: unknown) =>
        toast.show(e instanceof Error ? e.message : 'Your photo could not be saved. Try again.', 'error')
      );
    leave();
  };

  const ready = Boolean(source && stage && diameter > 0);

  return (
    <View style={[styles.screen, { paddingTop: insets.top, paddingBottom: insets.bottom + 12 }]}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          onPress={() => navigation.goBack()}
          hitSlop={8}
          style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
        >
          <Text maxFontSizeMultiplier={1.2} style={[PT.row, styles.bone]}>
            Cancel
          </Text>
        </Pressable>
        <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.navTitle, styles.bone]}>
          Move and scale
        </Text>
        <View style={styles.headerButton} />
      </View>

      <GestureDetector gesture={gesture}>
        <View
          style={styles.stage}
          onLayout={onStageLayout}
          accessible
          accessibilityLabel="Photo framing. Drag to move, pinch to zoom, double-tap to zoom in or out."
        >
          {ready ? (
            <Animated.View style={[styles.image, imageStyle]} pointerEvents="none">
              <Image
                source={{ uri }}
                style={StyleSheet.absoluteFill}
                contentFit="fill"
                accessibilityIgnoresInvertColors
              />
            </Animated.View>
          ) : null}
          {stage ? <CircleMask stage={stage} diameter={diameter} /> : null}
          {failed ? (
            <Text style={[PT.body, styles.failed]}>This photo couldn{'’'}t be opened. Try another.</Text>
          ) : null}
        </View>
      </GestureDetector>

      <Text maxFontSizeMultiplier={1.2} style={[PT.optionSub, styles.hint]}>
        Drag to move · pinch or double-tap to zoom
      </Text>

      <View style={styles.tools}>
        <Tool label="Rotate" onPress={() => setTurn((t) => ((t + 90) % 360) as Turn)} disabled={!ready}>
          <RotateIcon size={20} color={colors.bone} />
        </Tool>
        <Tool label="Zoom out" onPress={() => zoomAbout(scale.value / STEP_ZOOM, 0, 0, true)} disabled={!ready}>
          <Text style={styles.toolGlyph}>−</Text>
        </Tool>
        <Tool label="Zoom in" onPress={() => zoomAbout(scale.value * STEP_ZOOM, 0, 0, true)} disabled={!ready}>
          <Text style={styles.toolGlyph}>+</Text>
        </Tool>
        <Tool
          label="Reset"
          onPress={() => (turn === 0 ? reset(true) : setTurn(0))}
          disabled={!ready}
          text="Reset"
        />
      </View>

      <View style={styles.actions}>
        <PrimaryButton
          label="Use photo"
          surface="home"
          disabled={!ready}
          accessibilityHint="Crops the photo to the circle and makes it your profile photo"
          onPress={usePhoto}
        />
      </View>
    </View>
  );
}

/** The dim outside the circle, and the circle's own hairline. */
function CircleMask({ stage, diameter }: { stage: Size; diameter: number }) {
  const { width, height } = stage;
  const r = diameter / 2;
  const cx = width / 2;
  const cy = height / 2;
  const hole = `M${cx - r},${cy} a${r},${r} 0 1,0 ${diameter},0 a${r},${r} 0 1,0 ${-diameter},0 Z`;
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none" width={width} height={height}>
      <Path d={`M0,0 H${width} V${height} H0 Z ${hole}`} fill="rgba(16,15,14,0.72)" fillRule="evenodd" />
      <Circle cx={cx} cy={cy} r={r} stroke="rgba(247,244,239,0.55)" strokeWidth={1.5} fill="none" />
    </Svg>
  );
}

function Tool({
  label,
  onPress,
  disabled,
  children,
  text,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  children?: React.ReactNode;
  text?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.tool, text ? styles.toolWide : null, (pressed || disabled) && styles.pressed]}
    >
      {children}
      {text ? (
        <Text maxFontSizeMultiplier={1.2} style={[PT.pill, styles.bone]}>
          {text}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  bone: { color: P.bone },
  header: {
    height: 52,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerButton: { minWidth: 64, height: 44, justifyContent: 'center' },
  stage: { flex: 1, overflow: 'hidden' },
  image: { position: 'absolute' },
  failed: { position: 'absolute', left: 24, right: 24, top: '48%', textAlign: 'center', color: P.bone75 },
  hint: { textAlign: 'center', color: P.bone55, marginTop: 10 },
  tools: { flexDirection: 'row', justifyContent: 'center', gap: 12, marginTop: 16 },
  tool: {
    minWidth: 48,
    height: 44,
    borderRadius: 22,
    paddingHorizontal: 14,
    backgroundColor: colors.buttonDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toolWide: { paddingHorizontal: 18 },
  toolGlyph: { fontSize: 22, lineHeight: 24, color: P.bone, includeFontPadding: false },
  actions: { paddingHorizontal: 20, marginTop: 18 },
  pressed: { opacity: 0.5 },
});
