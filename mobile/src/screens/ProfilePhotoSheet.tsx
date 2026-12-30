// mobile/src/screens/ProfilePhotoSheet.tsx
//
// Design/design_handoff_profile 4c: the profile photo's action sheet. A 64pt
// preview of what is there now, then:
//
//   * Take photo — the front camera, the system's square crop, set.
//   * Choose from library — the system picker, the same crop, set.
//   * Generate with AI — the template upload flow on a portrait template,
//     launched with `purpose: 'profile'` so its result offers "Set as
//     profile photo" (4d / 4d2). The badge is that template's real cost.
//   * Remove photo — back to the initials. Only when a photo is set.
//
// The sheet slides away BEFORE the camera or picker opens: presenting a
// system picker over a modal that is itself mid-dismissal is how iOS ends up
// refusing to show it. The picture then goes to the cropper
// (screens/AvatarCropScreen.tsx), where the person frames it in the circle.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { IconProps } from '../design/icons/Icon';
import { LibraryIcon, ProfileCameraIcon, SparklesIcon, TrashIcon } from '../design/icons/profile';
import { AccountAvatarCircle } from '../design/profile/ProfileAvatar';
import { Grabber, SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { removeAvatar } from '../commerce/profile';
import { navigate } from '../app/navigationRef';
import { PROFILE_PHOTO_STYLE_ID } from '../domain/styleCatalog';
import { pickProfilePhoto } from '../platform/pickImage';
import { useProfileStore } from '../state/profileStore';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'ProfilePhoto'>;

async function pickAndFrame(source: 'camera' | 'library') {
  try {
    const picked = await pickProfilePhoto(source);
    if (!picked) return;
    // The app-level navigator: this sheet's own screen is gone by now.
    navigate('AvatarCrop', { uri: picked.uri, width: picked.width, height: picked.height, returnTo: 'back' });
  } catch (e) {
    useToastStore
      .getState()
      .show(e instanceof Error ? e.message : "Couldn't open that photo. Try again.", 'error');
  }
}

async function remove() {
  const toast = useToastStore.getState();
  try {
    await removeAvatar();
    toast.show('Photo removed');
  } catch (e) {
    toast.show(e instanceof Error ? e.message : 'Your photo could not be removed. Try again.', 'error');
  }
}

export function ProfilePhotoSheet({ navigation }: Props) {
  const hasPhoto = useProfileStore((s) => Boolean(s.pendingAvatarUri ?? s.profile?.avatarUrl));
  const template = useStyleCatalogStore((s) => s.styleById(PROFILE_PHOTO_STYLE_ID));

  return (
    <SheetModal kind="action" accessibilityLabel="Profile photo" contentStyle={styles.card}>
      {({ close }) => (
        <>
          <Grabber />
          <View style={styles.header}>
            <AccountAvatarCircle size={64} fontSize={23} />
            <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.sheetTitle, styles.ink]}>
              Profile photo
            </Text>
          </View>

          <Option
            label="Take photo"
            sub="Use the front camera"
            icon={ProfileCameraIcon}
            onPress={() => close(() => void pickAndFrame('camera'))}
          />
          <Option
            label="Choose from library"
            sub="Pick any photo"
            icon={LibraryIcon}
            onPress={() => close(() => void pickAndFrame('library'))}
          />
          {template ? (
            <Option
              label="Generate with AI"
              sub="Styled portraits from your selfie"
              icon={SparklesIcon}
              featured
              badge={`${template.creditCost} credits`}
              onPress={() =>
                close(() =>
                  navigation.navigate('TemplateUpload', { styleId: template.id, purpose: 'profile' })
                )
              }
            />
          ) : null}
          {hasPhoto ? (
            <Option
              label="Remove photo"
              sub="Show your initials instead"
              icon={TrashIcon}
              danger
              onPress={() => close(() => void remove())}
            />
          ) : null}
        </>
      )}
    </SheetModal>
  );
}

function Option({
  label,
  sub,
  icon: Icon,
  onPress,
  featured = false,
  danger = false,
  badge,
}: {
  label: string;
  sub: string;
  icon: React.ComponentType<IconProps>;
  onPress: () => void;
  featured?: boolean;
  danger?: boolean;
  badge?: string;
}) {
  const tile = featured ? null : danger ? 'rgba(184,65,47,0.08)' : 'rgba(26,24,21,0.06)';
  const glyph = featured ? P.emberInk : danger ? P.danger : P.ink;
  const body = (
    <>
      {featured ? (
        <LinearGradient colors={[P.ember, P.peach]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.tile}>
          <Icon size={19} color={glyph} />
        </LinearGradient>
      ) : (
        <View style={[styles.tile, { backgroundColor: tile! }]}>
          <Icon size={19} color={glyph} />
        </View>
      )}
      <View style={styles.optionText}>
        <Text maxFontSizeMultiplier={1.2} style={[PT.optionTitle, { color: danger ? P.danger : P.ink }]}>
          {label}
        </Text>
        <Text maxFontSizeMultiplier={1.2} style={[PT.optionSub, { color: P.ink50 }]}>
          {sub}
        </Text>
      </View>
      {badge ? (
        <Text maxFontSizeMultiplier={1.2} style={[PT.badge, { color: P.ember }]}>
          {badge}
        </Text>
      ) : null}
    </>
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
      accessibilityHint={sub}
      onPress={onPress}
      style={({ pressed }) => [styles.optionWrap, pressed && styles.pressed]}
    >
      {featured ? (
        <LinearGradient
          colors={['rgba(239,162,122,0.18)', 'rgba(239,162,122,0.04)']}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={styles.option}
        >
          {body}
        </LinearGradient>
      ) : (
        <View style={styles.option}>{body}</View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { paddingBottom: 8 },
  ink: { color: P.ink },
  header: { alignItems: 'center', gap: 6, paddingTop: 8, paddingBottom: 16 },
  optionWrap: { marginHorizontal: 10 },
  option: {
    minHeight: 58,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  tile: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  optionText: { flex: 1, gap: 2 },
  pressed: { opacity: 0.6 },
});
