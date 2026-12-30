// mobile/src/sheets/PhotoSourceSheet.tsx
//
// Frame 1c of `Design/design_handoff_template_upload_flow`: the floating
// "Add a photo" card. Not sheets/ImportSheet.tsx — that one is two bare rows
// inside the shared edge-to-edge BottomSheet, while this handoff draws a
// card inset `gutter.floating` from the screen edges with a serif title,
// two filled option tiles that carry a subtitle each, and its own Cancel
// row. Its fill (`colors.sheetAlt`) and inset are the tokens the design
// system already reserved for exactly this "import action sheet", so it is
// new layout, not new styling.
//
// Scrim first, card second, both rendered by the caller's screen as its
// last children — the same render-order z-stacking BottomSheet.tsx relies
// on. The card stays mounted and slides off-screen when closed (same as
// BottomSheet), so its buttons are hidden from the accessibility tree
// rather than unmounted.
import React from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { blur, bone, colors, curve, duration, gutter, radii, solidFallback, white } from '../design';
import { AppText } from '../design/components/AppText';
import { Scrim } from '../design/components/Scrim';
import { CameraIcon } from '../design/icons/camera';
import { PhotoLibraryIcon } from '../design/icons/photoLibrary';

/** Comfortably more than the card's own height, so a closed card is fully
 *  off-screen on every device without measuring it. */
const OFFSCREEN = 420;

interface PhotoSourceSheetProps {
  open: boolean;
  onChoosePhotos: () => void;
  onTakePhoto: () => void;
  onCancel: () => void;
}

export function PhotoSourceSheet({ open, onChoosePhotos, onTakePhoto, onCancel }: PhotoSourceSheetProps) {
  const insets = useSafeAreaInsets();
  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: withTiming(open ? 0 : OFFSCREEN, { duration: duration.sheet, easing: curve.emphasized }) },
    ],
  }));

  return (
    <>
      <Scrim visible={open} accessibilityLabel="Close Add a photo" onPress={onCancel} />
      <Animated.View
        accessibilityViewIsModal={open}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        pointerEvents={open ? 'box-none' : 'none'}
        // The handoff's 30pt bottom inset is measured from the frame's edge,
        // which on its iPhone already includes the home indicator — so it is
        // a floor, not an addition to the safe area.
        style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 30) }, cardStyle]}
      >
        <View style={styles.card}>
          {Platform.OS === 'ios' ? (
            <>
              <BlurView intensity={blur.sheet} tint="dark" style={StyleSheet.absoluteFill} />
              <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.sheetAlt }]} />
            </>
          ) : (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: solidFallback.sheet }]} />
          )}

          <View style={styles.header}>
            <AppText variant="importTitle" color={colors.bone} accessibilityRole="header">
              Add a photo
            </AppText>
            <AppText variant="label" color={bone(0.5)} style={styles.subtitle}>
              Your original is never changed.
            </AppText>
          </View>

          <View style={styles.options}>
            <SourceOption
              title="Choose from Photos"
              subtitle="Pick from your library"
              icon={<PhotoLibraryIcon size={22} />}
              onPress={onChoosePhotos}
            />
            <SourceOption
              title="Take a Photo"
              subtitle="Use the camera"
              icon={<CameraIcon size={22} />}
              onPress={onTakePhoto}
            />
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel"
            onPress={onCancel}
            style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
          >
            <AppText variant="body" color={bone(0.6)}>
              Cancel
            </AppText>
          </Pressable>
        </View>
      </Animated.View>
    </>
  );
}

function SourceOption({
  title,
  subtitle,
  icon,
  onPress,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={subtitle}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && styles.pressed]}
    >
      {icon}
      <View>
        <AppText variant="optionTitle" color={colors.bone}>
          {title}
        </AppText>
        <AppText variant="link" color={bone(0.5)}>
          {subtitle}
        </AppText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: gutter.floating,
  },
  card: {
    borderRadius: radii.sheetFloat,
    borderWidth: 1,
    borderColor: white(0.1),
    overflow: 'hidden',
  },
  header: { paddingTop: 20, paddingHorizontal: 20, paddingBottom: 4 },
  subtitle: { marginTop: 6 },
  options: { paddingTop: 16, paddingHorizontal: gutter.sheetList, paddingBottom: 8, gap: 8 },
  option: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    borderRadius: radii.button,
    backgroundColor: white(0.07),
  },
  cancel: {
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 1,
    borderTopColor: white(0.08),
  },
  pressed: { opacity: 0.6 },
});
