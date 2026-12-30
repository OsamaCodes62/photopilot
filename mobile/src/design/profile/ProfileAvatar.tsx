// mobile/src/design/profile/ProfileAvatar.tsx
//
// The one circle every surface draws the account with
// (Design/design_handoff_profile): the Profile hero (104pt with its ring and
// camera badge), the photo sheet's 64pt preview, the tab bar's 24pt icon and
// Home's header avatar. Photo when there is one, otherwise the initials on
// the dark gradient, otherwise — a guest — the generic person.
//
// A photo is cached by its `avatarId`, not its URL: the backend mints a new
// signed URL on every read, and caching by that would re-download the same
// picture every time the profile refreshed. While an upload is running the
// local file is shown instead (`pendingAvatarUri`), so a pick lands at once.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { family } from '../type';
import { PersonIcon, ProfileCameraIcon } from '../icons/profile';
import { initialsFor } from '../../domain/initials';
import { useAccountStore } from '../../commerce/signIn';
import { useProfileStore } from '../../state/profileStore';
import { P } from './tokens';

export interface AvatarContentProps {
  size: number;
  /** Initials size; defaults to the handoff's ratio (36 on a 92 circle). */
  fontSize?: number;
  style?: StyleProp<ViewStyle>;
  /** How a guest looks: the Profile hero's frosted circle, or — in the tab
   *  bar and Home's header — the same dark disc a signed-in avatar sits on,
   *  with the person drawn in the initials' colour. */
  guest?: 'frost' | 'dark';
}

/** Reads the account itself, so every caller shows the same person. */
export function AccountAvatarCircle({ size, fontSize, style, guest = 'frost' }: AvatarContentProps) {
  const signedIn = useAccountStore((s) => s.userId !== null);
  const profile = useProfileStore((s) => s.profile);
  const pending = useProfileStore((s) => s.pendingAvatarUri);

  const circle = { width: size, height: size, borderRadius: size / 2 };
  if (!signedIn && guest === 'dark') {
    return (
      <LinearGradient
        colors={P.avatarFill}
        start={{ x: 0.15, y: 0 }}
        end={{ x: 0.85, y: 1 }}
        style={[circle, styles.center, style]}
      >
        <PersonIcon size={Math.round(size * 0.58)} color={P.initials} strokeWidth={1.9} />
      </LinearGradient>
    );
  }
  if (!signedIn) {
    return (
      <View style={[circle, styles.guest, style]}>
        <PersonIcon size={Math.round(size * 0.42)} color={P.ink42} />
      </View>
    );
  }

  const uri = pending ?? profile?.avatarUrl ?? null;
  if (uri) {
    return (
      <View style={[circle, styles.clip, style]}>
        <Image
          source={pending ? { uri } : { uri, cacheKey: profile?.avatarId ?? undefined }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
          accessibilityIgnoresInvertColors
        />
      </View>
    );
  }

  const initials = initialsFor(profile?.name, profile?.email);
  return (
    <LinearGradient
      colors={P.avatarFill}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.85, y: 1 }}
      style={[circle, styles.center, style]}
    >
      {initials ? (
        <Text
          allowFontScaling={false}
          numberOfLines={1}
          style={[styles.initials, { fontSize: fontSize ?? Math.round(size * 0.39) }]}
        >
          {initials}
        </Text>
      ) : (
        <PersonIcon size={Math.round(size * 0.46)} color={P.initials} />
      )}
    </LinearGradient>
  );
}

/** The Profile hero: 104pt, a 3pt ring sweeping ember to blush, a 3pt cream
 *  inner border, and the ink camera badge at the lower right. */
export function ProfileHeroAvatar({ showBadge }: { showBadge: boolean }) {
  return (
    <View style={styles.hero}>
      <LinearGradient
        colors={P.ring}
        start={{ x: 0.1, y: 0.9 }}
        end={{ x: 0.9, y: 0.1 }}
        style={styles.ring}
      >
        <View style={styles.ringInner}>
          <AccountAvatarCircle size={92} fontSize={36} />
        </View>
      </LinearGradient>
      {showBadge ? (
        <View style={styles.badge}>
          <ProfileCameraIcon size={15} color={P.bone} strokeWidth={1.9} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  guest: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,253,250,0.7)',
    boxShadow: 'inset 0px 0px 0px 1px rgba(26,24,21,0.06)',
  },
  clip: { overflow: 'hidden', backgroundColor: '#2A2320' },
  center: { alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  initials: {
    fontFamily: family.sansMedium,
    fontWeight: '500',
    color: P.initials,
    letterSpacing: 0.5,
    includeFontPadding: false,
  },
  hero: { width: 104, height: 104 },
  ring: { width: 104, height: 104, borderRadius: 52, padding: 3 },
  ringInner: {
    flex: 1,
    borderRadius: 49,
    borderWidth: 3,
    borderColor: P.ringInner,
    overflow: 'hidden',
  },
  badge: {
    position: 'absolute',
    right: 0,
    bottom: 2,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: P.ink,
    borderWidth: 3,
    borderColor: P.badgeBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
