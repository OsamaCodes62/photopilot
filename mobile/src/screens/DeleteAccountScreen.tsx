// mobile/src/screens/DeleteAccountScreen.tsx
//
// plan/07 §5.3's confirmation, drawn as Design/design_handoff_profile 4g: a
// large sheet over Account (top 120, radius 32) with a red trash tile, "Delete
// your account?", exactly what goes — including the live credit count — the
// store-subscription note, the typed word, and "Keep my account".
//
// What §5.3 requires, and this keeps:
//   * Two deliberate steps — type the word, then press — so deletion is never
//     one tap. The button stays inert (and looks it) until the word matches.
//   * The subscription warning, always visible, because the server cannot
//     cancel an Apple or Google subscription and billing after deletion is
//     "the single worst outcome available in this flow". A subscriber gets it
//     in red, with the way to Settings on it.
//
// One change from before the redesign, taken from the handoff: the word is
// matched case-insensitively (trimmed, `delete` counts). The old strict match
// guarded against a keyboard with autocapitalisation off; the field asks for
// capitals, and the explicit button press after typing is the second step
// either way.
//
// Tapping the dim does not close this sheet — it holds a destructive form
// mid-entry, and "Keep my account" is the way out. Re-authentication before
// the final delete (the handoff's "recommended") is not here: the app has no
// biometric module, and a password step only exists for email accounts.
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { TrashIcon } from '../design/icons/profile';
import { Grabber, SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { deleteAccount } from '../commerce/account';
import { billingStoreName, openSubscriptionSettings } from '../commerce/purchases';
import { useEntitlementStore } from '../state/entitlementStore';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'DeleteAccount'>;

/** The word the user must type. Exported for the test, so the test cannot
 *  drift from the screen by retyping the literal. */
export const CONFIRMATION_WORD = 'DELETE';

export function confirmationMatches(typed: string): boolean {
  return typed.trim().toUpperCase() === CONFIRMATION_WORD;
}

export function DeleteAccountScreen({ navigation }: Props) {
  const subscribed = useEntitlementStore((s) => s.subscribed);
  const credits = useEntitlementStore((s) => s.credits);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const storeName = billingStoreName();
  const storeLabel = storeName === 'Apple' ? 'App Store' : 'Google Play';
  const confirmed = confirmationMatches(typed);
  const armed = confirmed && !busy;

  async function openSubscriptions() {
    try {
      await openSubscriptionSettings();
    } catch {
      setError(`Open the ${storeName} store app and cancel your subscription there.`);
    }
  }

  return (
    <SheetModal kind="large" accessibilityLabel="Delete your account?" locked={busy}>
      {({ close }) => {
        async function confirm() {
          if (!armed) return;
          setBusy(true);
          setError('');
          try {
            const result = await deleteAccount();
            // popToTop rather than navigate('Home'): the stack below may hold
            // an Editor or a Result bound to a project whose files no longer
            // exist, and leaving those mounted is a crash waiting for a back
            // gesture. The tabs underneath are the signed-out app.
            navigation.popToTop();
            useToastStore
              .getState()
              .show(
                result.failures.length === 0
                  ? 'Account deleted'
                  : `Account deleted. Some local data could not be removed: ${result.failures.join(', ')}.`,
                result.failures.length === 0 ? 'success' : 'error'
              );
          } catch (e) {
            // Only a server-side failure reaches here, and it means the
            // account is still intact — a retryable error, not a partial
            // deletion.
            setError(e instanceof Error ? e.message : 'Your account could not be deleted right now.');
            setBusy(false);
          }
        }

        return (
          <View style={styles.flex}>
            <Grabber />
            <ScrollView
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
              automaticallyAdjustKeyboardInsets
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.trashTile}>
                <TrashIcon size={24} color={P.danger} strokeWidth={1.8} />
              </View>
              <Text maxFontSizeMultiplier={1.2} accessibilityRole="header" style={[PT.name, styles.title]}>
                Delete your account?
              </Text>
              <Text maxFontSizeMultiplier={1.2} style={[PT.deleteBody, styles.lead]}>
                This can{'’'}t be undone. You will lose:
              </Text>
              <View style={styles.bullets}>
                <Bullet text="All projects, edits and saved photos" />
                <Bullet text={`Your ${credits.toLocaleString('en-US')} remaining ${credits === 1 ? 'credit' : 'credits'}`} />
                <Bullet text="Your profile and sign-in" />
              </View>

              <View accessibilityRole={subscribed ? 'alert' : undefined} style={styles.noteBlock}>
                <Text
                  maxFontSizeMultiplier={1.2}
                  style={[PT.deleteNote, { color: subscribed ? P.danger : P.ink50 }]}
                >
                  {subscribed
                    ? `Your subscription is billed by ${storeName} and is not cancelled by deleting your account. `
                    : `An active ${storeLabel} subscription is not cancelled automatically. `}
                  {subscribed ? null : 'Manage it in Settings.'}
                </Text>
                {subscribed ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${storeName} subscription settings`}
                    accessibilityHint="Leaves PhotoPilot and opens the store app where you can cancel."
                    onPress={openSubscriptions}
                    hitSlop={8}
                    style={styles.manage}
                  >
                    <Text maxFontSizeMultiplier={1.2} style={[PT.deleteNote, styles.manageLabel]}>
                      Cancel it in Settings first →
                    </Text>
                  </Pressable>
                ) : null}
              </View>

              <Text maxFontSizeMultiplier={1.2} style={[PT.deletePrompt, styles.prompt]}>
                Type {CONFIRMATION_WORD} to confirm
              </Text>
              <TextInput
                value={typed}
                onChangeText={setTyped}
                editable={!busy}
                autoCapitalize="characters"
                autoCorrect={false}
                spellCheck={false}
                autoComplete="off"
                accessibilityLabel={`Type ${CONFIRMATION_WORD} to confirm account deletion`}
                placeholder={CONFIRMATION_WORD}
                placeholderTextColor={P.ink35}
                selectionColor={P.danger}
                returnKeyType="done"
                style={[PT.deleteInput, styles.input, confirmed && styles.inputArmed]}
              />

              {error !== '' && (
                <Text maxFontSizeMultiplier={1.2} accessibilityRole="alert" style={[PT.deleteNote, styles.error]}>
                  {error}
                </Text>
              )}

              <View style={styles.spacer} />

              <View style={styles.actions}>
                {/* The way out is the primary, first-read action; deleting
                    is the quieter one below it. */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Keep my account"
                  disabled={busy}
                  onPress={() => close()}
                  style={({ pressed }) => [styles.keep, pressed && styles.keepPressed]}
                >
                  <Text maxFontSizeMultiplier={1.2} style={[PT.button, { color: P.bone }]}>
                    Keep my account
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Delete my account permanently"
                  accessibilityState={{ disabled: !armed, busy }}
                  disabled={!armed}
                  onPress={confirm}
                  style={({ pressed }) => [
                    styles.destructive,
                    armed || busy ? styles.destructiveOn : styles.destructiveOff,
                    pressed && armed && styles.pressedScale,
                  ]}
                >
                  {busy ? <ActivityIndicator size="small" color={P.dangerInk} /> : null}
                  <Text
                    maxFontSizeMultiplier={1.2}
                    style={[PT.deleteButton, { color: armed || busy ? P.dangerInk : 'rgba(184,65,47,0.5)' }]}
                  >
                    {busy ? 'Deleting…' : 'Delete account'}
                  </Text>
                </Pressable>
              </View>
            </ScrollView>
          </View>
        );
      }}
    </SheetModal>
  );
}

function Bullet({ text }: { text: string }) {
  return (
    <View style={styles.bullet}>
      <View style={styles.dot} />
      <Text maxFontSizeMultiplier={1.2} style={[PT.deleteBody, styles.bulletText]}>
        {text}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: 22, paddingBottom: 12 },
  trashTile: {
    marginTop: 20,
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: 'rgba(184,65,47,0.1)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { marginTop: 16, color: P.ink },
  lead: { marginTop: 8, color: 'rgba(26,24,21,0.6)' },
  bullets: { marginTop: 14, gap: 10 },
  bullet: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: P.danger },
  bulletText: { flex: 1, color: P.ink, lineHeight: 20 },
  noteBlock: { marginTop: 14 },
  manage: { marginTop: 6, minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start' },
  manageLabel: { color: P.danger, fontWeight: '600' },
  prompt: { marginTop: 22, color: 'rgba(26,24,21,0.6)' },
  input: {
    marginTop: 8,
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: P.ink14,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 16,
    color: P.ink,
  },
  inputArmed: { borderColor: P.danger },
  error: { marginTop: 12, color: P.danger },
  spacer: { flex: 1, minHeight: 24 },
  actions: { gap: 8, paddingBottom: 8 },
  destructive: {
    height: 56,
    borderRadius: 18,
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  destructiveOn: { backgroundColor: P.danger },
  destructiveOff: { backgroundColor: 'rgba(184,65,47,0.12)' },
  keep: {
    height: 56,
    borderRadius: 18,
    backgroundColor: P.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keepPressed: { opacity: 0.8 },
  pressedScale: { transform: [{ scale: 0.98 }] },
});
