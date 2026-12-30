// mobile/src/screens/SetNewPasswordScreen.tsx
//
// The last step of "Forgot password?". The reset email's link opens the app
// (photopilot://auth/reset), App.tsx exchanges it for a Supabase session and
// opens this card; saving sets the password on that session and signs in to
// PhotoPilot with it (commerce/signIn.ts's `setNewPassword`).
//
// Same card as SignInEmail, on its own rather than stacked above SignIn:
// it is reached from an email, not from the chooser, so there is nothing
// underneath it to go back to.
//
// `mode: 'change'` is the Account screen's Password -> Change
// (Design/design_handoff_profile 4e): the same save, on the Supabase session
// an email account already has on this phone.
import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, gutter, inset, paywall, radii, touch } from '../design';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { CloseIcon } from '../design/icons/close';
import { PASSWORD_RULE, passwordMeetsPolicy, setNewPassword } from '../commerce/signIn';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'SetNewPassword'>;

export function SetNewPasswordScreen({ navigation, route }: Props) {
  const changing = route.params?.mode === 'change';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function save() {
    if (busy) return;
    if (!passwordMeetsPolicy(password)) {
      setMessage(PASSWORD_RULE);
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await setNewPassword(password);
      useToastStore.getState().show(changing ? 'Password updated' : "Password updated. You're signed in.");
      navigation.goBack();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Your password could not be updated.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={[styles.header, { marginTop: inset.paywallTop }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={10}
          disabled={busy}
          onPress={() => navigation.goBack()}
          style={styles.headerButton}
        >
          <CloseIcon size={13} color={paywall.closeGlyph} />
        </Pressable>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.heading}>
          <AppText variant="screenTitle" color={colors.bone} accessibilityRole="header">
            {changing ? 'Change your password' : 'Choose a new password'}
          </AppText>
          <AppText variant="body" color={colors.boneSecondary}>
            {changing
              ? 'Use it the next time you sign in with your email.'
              : `You'll be signed in once it's saved.`}
          </AppText>
        </View>
        <TextInput
          value={password}
          onChangeText={setPassword}
          autoFocus
          secureTextEntry
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="done"
          onSubmitEditing={save}
          placeholder="New password (8+ characters, letters and numbers)"
          placeholderTextColor={colors.bonePlaceholder}
          style={styles.input}
          editable={!busy}
          accessibilityLabel="New password"
        />
        <PrimaryButton
          label={busy ? 'Saving…' : 'Save password'}
          surface="paywall"
          disabled={busy}
          onPress={save}
          style={styles.save}
        />
        {message && (
          <AppText variant="label" color={paywall.accentLight} accessibilityRole="alert">
            {message}
          </AppText>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  header: {
    height: 44, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'flex-end', paddingHorizontal: gutter.paper,
  },
  headerButton: {
    width: 32, height: 32, borderRadius: radii.pill, backgroundColor: colors.paywallClose,
    borderWidth: 1, borderColor: colors.hairlineDark, alignItems: 'center', justifyContent: 'center',
  },
  content: { flexGrow: 1, paddingHorizontal: gutter.paper, paddingBottom: gutter.paper, gap: 12 },
  heading: { gap: 10, marginTop: 18, marginBottom: 18 },
  input: { minHeight: touch.min, borderWidth: 1, borderColor: colors.hairlineDark, borderRadius: radii.input, paddingHorizontal: 14, color: colors.bone, fontSize: 16, backgroundColor: colors.fieldFill },
  save: { marginTop: 4 },
});
