// mobile/src/screens/SignOutConfirmSheet.tsx
//
// Design/design_handoff_profile 4f: "Sign out of PhotoPilot?" over Account.
// A dark Sign out and a separate Cancel; tapping outside cancels.
//
// Signing out is commerce/signIn.ts's `signOut` — the same call as before
// the redesign, which never touches the account's balance. Afterwards the
// app is the signed-out app: the stack goes back to the tabs, Profile shows
// its guest state, and the Sign in chooser opens over it ("-> Sign in
// screen"), so someone switching accounts is one tap from the next one.
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { StackActions } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { signOut } from '../commerce/signIn';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'SignOutConfirm'>;

export function SignOutConfirmSheet({ navigation }: Props) {
  const [busy, setBusy] = useState(false);

  return (
    <SheetModal kind="action" accessibilityLabel="Sign out of PhotoPilot?" locked={busy}>
      {({ close }) => (
        <View style={styles.body}>
          <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.confirmTitle, styles.ink]}>
            Sign out of PhotoPilot?
          </Text>
          <Text maxFontSizeMultiplier={1.2} style={[PT.body, styles.subtitle]}>
            Your projects and credits stay saved to your account.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign out"
            accessibilityState={{ busy }}
            disabled={busy}
            onPress={async () => {
              setBusy(true);
              try {
                await signOut();
              } catch {
                // `signOut` only fails on best-effort steps; the session on
                // this phone has ended either way.
              }
              setBusy(false);
              close(() => {
                navigation.dispatch(StackActions.popToTop());
                navigation.navigate('Tabs', { screen: 'Profile' });
                navigation.navigate('SignIn');
                useToastStore.getState().show('Signed out');
              });
            }}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}
          >
            {busy ? <ActivityIndicator size="small" color={P.bone} /> : null}
            <Text maxFontSizeMultiplier={1.2} style={[PT.button, { color: P.bone }]}>
              {busy ? 'Signing out…' : 'Sign out'}
            </Text>
          </Pressable>
        </View>
      )}
    </SheetModal>
  );
}

const styles = StyleSheet.create({
  body: { paddingTop: 24, paddingHorizontal: 20, paddingBottom: 16, alignItems: 'center', gap: 6 },
  ink: { color: P.ink, textAlign: 'center' },
  subtitle: { maxWidth: 280, textAlign: 'center', color: P.ink56 },
  button: {
    marginTop: 14,
    alignSelf: 'stretch',
    height: 52,
    borderRadius: 16,
    backgroundColor: P.ink,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.8 },
});
