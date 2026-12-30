// mobile/src/screens/AccountScreen.tsx
//
// Design/design_handoff_profile 4e. Where the account's details live, and —
// deliberately far apart — the two ways to end it:
//
//   * DETAILS: Name (editable, EditName sheet), Email (read-only), Password
//     -> Change. Password only for an email account: an Apple or Google
//     account has no password here to change.
//   * Sign out: a neutral full-width card, not red — signing out loses
//     nothing (4f says so) — behind the SignOutConfirm sheet.
//   * Delete account: a small red text button pinned to the bottom, with the
//     note under it, behind the DeleteAccount sheet (4g).
//
// If the session ends while this screen is open (signed out elsewhere, the
// refresh token lapsed), there is no account left to show, so it steps back.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { SignOutIcon } from '../design/icons/profile';
import { HeaderGlow } from '../design/profile/HeaderGlow';
import { SettingsGroup, SettingsRow } from '../design/profile/SettingsList';
import { P, PT } from '../design/profile/tokens';
import { accountHasPassword, useAccountStore } from '../commerce/signIn';
import { refreshProfile } from '../commerce/profile';
import { useProfileStore } from '../state/profileStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'Account'>;

export function AccountScreen({ navigation }: Props) {
  const signedIn = useAccountStore((s) => s.userId !== null);
  const liveProfile = useProfileStore((s) => s.profile);
  // Signing out clears the profile while this screen is still showing under
  // the sign-out sheet's exit; keep the last details on screen until it has
  // left, rather than flashing "—" and "Add your name" for a moment.
  const lastProfile = useRef(liveProfile);
  if (liveProfile) lastProfile.current = liveProfile;
  const profile = liveProfile ?? (signedIn ? null : lastProfile.current);
  const [hasPassword, setHasPassword] = useState(false);

  useEffect(() => {
    void accountHasPassword().then(setHasPassword);
    void refreshProfile().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!signedIn && navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
  }, [navigation, signedIn]);

  return (
    <View style={styles.screen}>
      <HeaderGlow />
      <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
        <View style={styles.nav}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back"
            onPress={() => navigation.goBack()}
            style={({ pressed }) => [styles.back, pressed && styles.pressed]}
          >
            <ChevronBackIcon size={16} color={P.ink} />
          </Pressable>
          <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.navTitle, styles.title]}>
            Account
          </Text>
        </View>

        <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
          <View style={styles.details}>
            <SettingsGroup label="DETAILS">
              <SettingsRow
                label="Name"
                value={profile?.name ?? 'Add your name'}
                onPress={() => navigation.navigate('EditName')}
                accessibilityHint="Changes the name and initials on your profile."
              />
              <SettingsRow label="Email" value={profile?.email ?? '—'} valueShrinks />
              {hasPassword ? (
                <SettingsRow
                  label="Password"
                  value="Change"
                  onPress={() => navigation.navigate('SetNewPassword', { mode: 'change' })}
                />
              ) : null}
            </SettingsGroup>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out"
            accessibilityHint="Asks before signing out. Your projects and credits stay on your account."
            onPress={() => navigation.navigate('SignOutConfirm')}
            style={({ pressed }) => [styles.signOut, pressed && styles.pressedCard]}
          >
            <SignOutIcon size={19} color={P.ink} />
            <Text maxFontSizeMultiplier={1.2} style={[PT.row, styles.ink]}>
              Sign out
            </Text>
          </Pressable>

          <View style={styles.spacer} />

          <View style={styles.danger}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Delete account"
              accessibilityHint="Asks you to confirm before permanently erasing your account."
              onPress={() => navigation.navigate('DeleteAccount')}
              style={({ pressed }) => [styles.deleteButton, pressed && styles.pressed]}
            >
              <Text maxFontSizeMultiplier={1.2} style={[PT.deleteLink, { color: P.danger }]}>
                Delete account
              </Text>
            </Pressable>
            <Text maxFontSizeMultiplier={1.2} style={[PT.note, styles.note]}>
              Deleting removes your projects, edits and credits permanently.
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: P.paper },
  flex: { flex: 1 },
  ink: { color: P.ink },
  nav: { height: 44, marginHorizontal: 20, flexDirection: 'row', alignItems: 'center' },
  back: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: P.frost,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  title: { position: 'absolute', left: 0, right: 0, textAlign: 'center', color: P.ink },
  content: { flexGrow: 1, paddingHorizontal: 20 },
  details: { marginTop: 22 },
  signOut: {
    marginTop: 22,
    height: 56,
    borderRadius: 18,
    backgroundColor: P.card,
    boxShadow: P.cardShadow,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  spacer: { flex: 1, minHeight: 40 },
  danger: { alignItems: 'center', gap: 10, paddingBottom: 14 },
  deleteButton: { height: 44, paddingHorizontal: 16, justifyContent: 'center' },
  note: { maxWidth: 280, textAlign: 'center', color: P.ink45 },
  pressed: { opacity: 0.6 },
  pressedCard: { transform: [{ scale: 0.98 }] },
});
