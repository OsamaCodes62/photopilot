// mobile/src/features/editor-tour/EditorTour.tsx
//
// The editor's first-run tour: two tooltips, each with a looping demo clip,
// that say what PhotoPilot does by showing it on the controls it happens on.
//
//   1. "Describe any change" — over the prompt tray, with the relight clip:
//      typing an edit changes the whole photo (light, style, scene).
//   2. "Change just one part" — over the Select area pill, with the inpaint
//      clip: paint something, say what goes there.
//
// Shown once per install (tourStorage.ts), only in the plain editor, where
// both controls exist. Positioned from the tray's measured height rather
// than by measuring the controls themselves: the Select area pill is the top
// of the measured tray block, at the left edge, and the prompt field is the
// tray's last row.
// Skip, or Got it on the last step, ends it; tapping the dimmed area does
// nothing, so it is never dismissed by accident mid-sentence.
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import { colors, radii } from '../../design';
import { AppText } from '../../design/components/AppText';
import { LoopingVideo } from '../../design/components/LoopingVideo';

/** The prompt field's top edge above the bottom inset: the tray's 16pt
 *  bottom padding plus the field. The describe tip points here. */
const PROMPT_FIELD_TOP = 66;
/** Gap between the card's pointer and what it points at. */
const POINTER_GAP = 10;
const POINTER_SIZE = 14;
/** The demo clips are square (assets/video/tip-*.mp4). */
const MEDIA_SIZE = 220;

export interface TourStep {
  key: 'describe' | 'area';
  title: string;
  body: string;
  video: number;
}

export const EDITOR_TOUR_STEPS: TourStep[] = [
  {
    key: 'describe',
    title: 'Describe any change',
    body: 'Type what you want, like “light from the left” or “golden hour”, and PhotoPilot edits the whole photo.',
    video: require('../../../assets/video/tip-relight.mp4'),
  },
  {
    key: 'area',
    title: 'Change just one part',
    body: 'Tap Select area, paint over something, then say what should be there, or add a photo of it.',
    video: require('../../../assets/video/tip-inpaint.mp4'),
  },
];

interface EditorTourProps {
  /** The tray's height above the bottom inset (EditorScreen `trayHeight`). */
  trayHeight: number;
  bottomInset: number;
  onDone: () => void;
}

export function EditorTour({ trayHeight, bottomInset, onDone }: EditorTourProps) {
  const [index, setIndex] = useState(0);
  const step = EDITOR_TOUR_STEPS[index];
  const last = index === EDITOR_TOUR_STEPS.length - 1;
  const pointsAtArea = step.key === 'area';
  // Measured from the bottom of the screen. `trayHeight` is the whole tray
  // block INCLUDING the Select area pill on top of it, so its top is the
  // pill's top; the describe tip points down at the prompt field instead.
  const anchor = pointsAtArea ? trayHeight + bottomInset : bottomInset + PROMPT_FIELD_TOP;

  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(160)}
      style={styles.overlay}
      accessibilityViewIsModal
    >
      <View style={styles.scrim} />
      <View
        key={step.key}
        style={[styles.card, { bottom: anchor + POINTER_GAP + POINTER_SIZE / 2 }]}
        accessibilityRole="alert"
        accessibilityLabel={`${step.title}. ${step.body}`}
      >
        <View style={styles.media}>
          {/* Both clips mount with the tour and only the current one plays
              and shows: the next tip's clip is decoded before Next is
              tapped, so it never opens on an empty box. */}
          {EDITOR_TOUR_STEPS.map((s, i) => (
            <LoopingVideo
              key={s.key}
              source={s.video}
              active={i === index}
              contentFit="contain"
              style={[StyleSheet.absoluteFill, i !== index && styles.hidden]}
            />
          ))}
        </View>
        <View style={styles.copy}>
          <AppText variant="sectionLabel" color={colors.ember}>
            {`TIP ${index + 1} OF ${EDITOR_TOUR_STEPS.length}`}
          </AppText>
          <AppText variant="trayTitle" color={colors.bone}>
            {step.title}
          </AppText>
          <AppText variant="body" color={colors.boneSecondary}>
            {step.body}
          </AppText>
        </View>
        <View style={styles.footer}>
          {last ? (
            <View />
          ) : (
            <Pressable accessibilityRole="button" hitSlop={10} onPress={onDone}>
              <AppText variant="link" color={colors.boneSecondary}>
                Skip
              </AppText>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => (last ? onDone() : setIndex(index + 1))}
            style={({ pressed }) => [styles.next, pressed && styles.pressed]}
          >
            <AppText variant="rowSemi" color={colors.emberInk}>
              {last ? 'Got it' : 'Next'}
            </AppText>
          </Pressable>
        </View>
        <View style={[styles.pointer, pointsAtArea ? styles.pointerArea : styles.pointerPrompt]} />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 50 },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(8,7,7,0.6)' },
  card: {
    position: 'absolute',
    left: 16,
    right: 16,
    backgroundColor: colors.pickerTile,
    borderRadius: radii.sheetFloat,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  // Square, like the clips themselves, and shown whole ("contain"): a wide
  // box cover-cropped the top and bottom of every demo.
  media: {
    height: MEDIA_SIZE,
    width: MEDIA_SIZE,
    alignSelf: 'center',
    marginTop: 12,
    borderRadius: radii.button,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  copy: { paddingHorizontal: 18, paddingTop: 14, gap: 6 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 16,
  },
  next: {
    backgroundColor: colors.ember,
    borderRadius: radii.button,
    paddingHorizontal: 22,
    paddingVertical: 10,
  },
  pressed: { opacity: 0.8 },
  hidden: { opacity: 0 },
  // A rotated square half-hidden under the card: the tooltip's tail.
  pointer: {
    position: 'absolute',
    bottom: -POINTER_SIZE / 2,
    width: POINTER_SIZE,
    height: POINTER_SIZE,
    backgroundColor: colors.pickerTile,
    borderRightWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.hairlineDark,
    transform: [{ rotate: '45deg' }],
  },
  pointerPrompt: { alignSelf: 'center' },
  // Over the Select area pill, which starts at the screen's 16pt gutter.
  pointerArea: { left: 44 },
});
