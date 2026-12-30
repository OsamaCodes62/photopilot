// mobile/src/features/template-editor/ImagePickSheet.tsx
//
// The guided editor's image picker (Design/design_handoff_template_upload_
// flow 1j, 1k, 1l and the + tile). The same floating card as
// sheets/PhotoSourceSheet.tsx, bound to ONE slot: its title says what the
// image is for ("Choose a style reference"), its subtitle what it replaces,
// and — when it fills a spot in the sentence — a context card quotes the few
// words around that spot with the tag highlighted, so the user sees exactly
// which mention they are filling. A step label heads it during the two-step
// "both images removed" sequence.
//
// Cancel closes it and changes nothing else (1m): the tag stays "Upload
// image" and Send stays off.
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { blur, bone, colors, curve, duration, gutter, radii, solidFallback, white } from '../../design';
import { AppText } from '../../design/components/AppText';
import { Scrim } from '../../design/components/Scrim';
import { CameraIcon } from '../../design/icons/camera';
import { PhotoLibraryIcon } from '../../design/icons/photoLibrary';
import { recentPhotos } from '../../persistence/recentPhotos';
import type { RecentPhoto } from '../../persistence/recentPhotos';
import { UploadTag } from './GuidedSentence';

const OFFSCREEN = 720;

/** Words of an excerpt, with a leading or trailing ellipsis kept on its
 *  neighbour so it never wraps onto a line alone. */
const words = (text: string) =>
  text
    .replace(/^… /, '…\u00A0')
    .replace(/ …$/, '\u00A0…')
    .split(/[ \t\n]+/)
    .filter(Boolean);

export interface PickSheetContent {
  title: string;
  subtitle: string;
  stepLabel: string | null;
  /** The sentence around the spot being filled, when there is one. */
  excerpt: { before: string; after: string; label: string } | null;
}

interface ImagePickSheetProps {
  open: boolean;
  content: PickSheetContent | null;
  onPickRecent: (photo: RecentPhoto) => void;
  onChoosePhotos: () => void;
  onTakePhoto: () => void;
  onCancel: () => void;
}

export function ImagePickSheet({ open, content, onPickRecent, onChoosePhotos, onTakePhoto, onCancel }: ImagePickSheetProps) {
  const insets = useSafeAreaInsets();
  const [recents, setRecents] = useState<RecentPhoto[]>([]);
  // The card stays mounted while it slides out, so keep showing the copy it
  // opened with rather than blanking mid-animation.
  const [shown, setShown] = useState<PickSheetContent | null>(content);
  useEffect(() => {
    if (content) setShown(content);
  }, [content]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    recentPhotos()
      .then((list) => {
        if (!cancelled) setRecents(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: withTiming(open ? 0 : OFFSCREEN, { duration: duration.sheet, easing: curve.emphasized }) },
    ],
  }));

  return (
    <>
      <Scrim visible={open} accessibilityLabel="Close the image picker" onPress={onCancel} />
      <Animated.View
        accessibilityViewIsModal={open}
        accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
        pointerEvents={open ? 'box-none' : 'none'}
        style={[styles.wrap, { paddingBottom: Math.max(insets.bottom, 30) }, cardStyle]}
      >
        <View style={styles.card}>
          {Platform.OS === 'ios' ? (
            <>
              <BlurView intensity={blur.sheet} tint="dark" style={StyleSheet.absoluteFill} />
              <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(28,26,25,0.94)' }]} />
            </>
          ) : (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: solidFallback.sheet }]} />
          )}

          {shown ? (
            <>
              <View style={styles.header}>
                {shown.stepLabel ? (
                  <AppText variant="slotTag" color="#D4703E" style={styles.step}>
                    {shown.stepLabel}
                  </AppText>
                ) : null}
                <AppText variant="importTitle" color={colors.bone} accessibilityRole="header">
                  {shown.title}
                </AppText>
                <AppText variant="label" color={colors.boneSecondary} style={styles.subtitle}>
                  {shown.subtitle}
                </AppText>
              </View>

              {shown.excerpt ? (
                <View style={styles.context}>
                  <AppText variant="slotTag" color={bone(0.5)}>
                    FILLS THIS SPOT IN YOUR PROMPT
                  </AppText>
                  {/* Word by word, like the guided sentence itself, so the
                      text after the tag wraps beside it rather than dropping
                      to a line of its own. */}
                  <View style={styles.excerpt}>
                    {words(shown.excerpt.before).map((w, i) => (
                      <AppText key={`b${i}`} variant="label" color={bone(0.72)} style={[styles.excerptText, styles.space]}>
                        {w}
                      </AppText>
                    ))}
                    <UploadTag label={shown.excerpt.label} highlighted />
                    {words(shown.excerpt.after).map((w, i) => (
                      <AppText
                        key={`a${i}`}
                        variant="label"
                        color={bone(0.72)}
                        // Punctuation right after the tag sits against it.
                        style={[styles.excerptText, (i > 0 || !/^[,.;:]/.test(w)) && styles.spaceBefore]}
                      >
                        {w}
                      </AppText>
                    ))}
                  </View>
                </View>
              ) : null}
            </>
          ) : null}

          {recents.length > 0 ? (
            <View style={styles.recentBlock}>
              <AppText variant="sectionLabel" color={bone(0.5)} style={styles.recentLabel}>
                RECENT
              </AppText>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recentRow}>
                {recents.map((photo) => (
                  <Pressable
                    key={photo.uri}
                    accessibilityRole="button"
                    accessibilityLabel="Recent photo"
                    accessibilityHint="Uses this photo"
                    onPress={() => onPickRecent(photo)}
                    style={({ pressed }) => [styles.recentThumb, pressed && styles.pressed]}
                  >
                    <Image source={{ uri: photo.thumbUri }} style={StyleSheet.absoluteFill} contentFit="cover" />
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}

          <View style={styles.options}>
            <SourceRow title="Choose from Photos" icon={<PhotoLibraryIcon size={22} />} onPress={onChoosePhotos} />
            <SourceRow title="Take a Photo" icon={<CameraIcon size={22} />} onPress={onTakePhoto} />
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

function SourceRow({ title, icon, onPress }: { title: string; icon: React.ReactNode; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && styles.pressed]}
    >
      {icon}
      <AppText variant="optionTitle" color={colors.bone}>
        {title}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: gutter.floating },
  card: { borderRadius: radii.sheetFloat, borderWidth: 1, borderColor: white(0.1), overflow: 'hidden' },
  header: { paddingTop: 20, paddingHorizontal: 20, paddingBottom: 4 },
  step: { marginBottom: 8 },
  subtitle: { marginTop: 6, lineHeight: 20.3 },
  context: {
    marginTop: 14,
    marginHorizontal: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: radii.project,
    backgroundColor: white(0.04),
    borderWidth: 1,
    borderColor: white(0.08),
    gap: 6,
  },
  excerpt: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  excerptText: { lineHeight: 32 },
  space: { marginRight: 4 },
  spaceBefore: { marginLeft: 4 },
  recentBlock: { paddingTop: 14 },
  recentLabel: { paddingHorizontal: 20, marginBottom: 8 },
  recentRow: { paddingHorizontal: 12, gap: 8 },
  recentThumb: {
    width: 72,
    height: 96,
    borderRadius: radii.card,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  options: { paddingTop: 14, paddingHorizontal: gutter.sheetList, paddingBottom: 8, gap: 8 },
  option: {
    minHeight: 56,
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
