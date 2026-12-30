// mobile/src/screens/SignInScreen.tsx
//
// The first of two stacked sign-in cards: the three ways in. The email form
// is a SEPARATE route (SignInEmailScreen) pushed above this one, not a step
// swapped into it — see app/routes.ts's SignInEmail. That is what gives the
// pair the native stacked-sheet transition, and it keeps the keyboard on a
// card of its own so it can never crowd the Apple/Google buttons.
//
// Layout follows EarnCreditsScreen/PaywallScreen: a FIXED header carrying
// the circular close glyph at `inset.paywallTop`, then a scroll view. The
// header sits outside the ScrollView so nothing can push it off the top.
import React, { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, gutter, inset, paywall, radii, touch } from '../design';
import { BrandLogo } from '../design/components/BrandLogo';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { CloseIcon } from '../design/icons/close';
import { closeSignInModal } from '../app/closeCommercialModal';
import { isSignInCancelled, signInWithApple, signInWithGoogle } from '../commerce/signIn';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'SignIn'>;

type Provider = 'apple' | 'google';

/** The provider that belongs to the platform gets the ember fill; the other
 *  stays an outlined secondary. On iOS that is also what Apple asks for —
 *  Sign in with Apple must be at least as prominent as the alternatives —
 *  and on Android, where Sign in with Apple is not offered at all
 *  (expo-apple-authentication is iOS-only), Google is the one to lead with. */
const PRIMARY_PROVIDER: Provider = Platform.OS === 'ios' ? 'apple' : 'google';
const PROVIDER_LABEL: Record<Provider, string> = { apple: 'Apple', google: 'Google' };

export function SignInScreen({ navigation }: Props) {
  const [busy, setBusy] = useState<'apple' | 'google' | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function social(provider: 'apple' | 'google') {
    if (busy) return;
    setBusy(provider);
    setMessage(null);
    try {
      await (provider === 'apple' ? signInWithApple() : signInWithGoogle());
      // The chain, not goBack: signing in here is signing in, and the user
      // should land back in the app rather than on another sign-in card.
      closeSignInModal(navigation);
    } catch (error) {
      if (!isSignInCancelled(error)) {
        setMessage(error instanceof Error ? error.message : 'Sign-in could not be completed.');
      }
    } finally {
      setBusy(null);
    }
  }

  const socialButton = (label: string, action: () => void, kind: 'apple' | 'google') => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Continue with ${label}`}
      disabled={busy !== null}
      onPress={action}
      style={[styles.social, busy !== null && styles.disabled]}
    >
      {busy === kind ? <ActivityIndicator color={colors.bone} /> : <AppText variant="rowSemi" color={colors.bone}>Continue with {label}</AppText>}
    </Pressable>
  );

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={[styles.header, { marginTop: inset.paywallTop }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close sign in"
          hitSlop={10}
          disabled={busy !== null}
          onPress={() => closeSignInModal(navigation)}
          style={styles.headerButton}
        >
          <CloseIcon size={13} color={paywall.closeGlyph} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.heading}>
          <BrandLogo variant="mark" height={52} style={styles.mark} />
          <AppText variant="screenTitle" color={colors.bone} accessibilityRole="header">Save your edits</AppText>
          <AppText variant="body" color={colors.boneSecondary}>One account keeps your credits and projects with you.</AppText>
        </View>
        <PrimaryButton
          label={busy === PRIMARY_PROVIDER ? 'Signing you in…' : `Continue with ${PROVIDER_LABEL[PRIMARY_PROVIDER]}`}
          surface="paywall"
          disabled={busy !== null}
          onPress={() => social(PRIMARY_PROVIDER)}
          accessibilityLabel={busy === PRIMARY_PROVIDER ? undefined : `Continue with ${PROVIDER_LABEL[PRIMARY_PROVIDER]}`}
        />
        {/* Only iOS has a second provider to offer; Android's Google button
            is the primary one above. */}
        {Platform.OS === 'ios' && socialButton('Google', () => social('google'), 'google')}
        <View style={styles.divider}><View style={styles.line} /><AppText variant="label" color={colors.bonePlaceholder}>OR</AppText><View style={styles.line} /></View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Continue with email"
          accessibilityHint="Opens the email and password form"
          disabled={busy !== null}
          onPress={() => { setMessage(null); navigation.navigate('SignInEmail', { mode: 'signIn' }); }}
          style={[styles.social, busy !== null && styles.disabled]}
        >
          <AppText variant="rowSemi" color={colors.bone}>Continue with email</AppText>
        </Pressable>
        {message && <AppText variant="label" color={paywall.accentLight} style={styles.message} accessibilityRole="alert">{message}</AppText>}
        <AppText variant="historyMeta" color={colors.bonePlaceholder} style={styles.terms}>By continuing, you agree to PhotoPilot{"'"}s Terms and Privacy Policy.</AppText>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  /** `marginTop: inset.paywallTop` is applied inline — the same 50pt the
   *  other modal sheets give their close button, so it never crowds the
   *  sheet's rounded top edge. */
  header: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: gutter.paper },
  headerButton: {
    width: 32, height: 32, borderRadius: radii.pill, backgroundColor: colors.paywallClose,
    borderWidth: 1, borderColor: colors.hairlineDark, alignItems: 'center', justifyContent: 'center',
  },
  content: { flexGrow: 1, paddingHorizontal: gutter.paper, paddingBottom: gutter.paper, gap: 12 },
  heading: { gap: 10, marginTop: 18, marginBottom: 18 },
  mark: { marginBottom: 8 },
  social: { minHeight: touch.primaryButton.paywall, borderWidth: 1, borderColor: colors.hairlineDark, borderRadius: radii.button, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.fieldFill },
  divider: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 8 }, line: { flex: 1, height: 1, backgroundColor: colors.hairlineDark },
  disabled: { opacity: 0.55 }, message: { marginTop: 4 }, terms: { textAlign: 'center', marginTop: 12 },
});
