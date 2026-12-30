// mobile/src/design/components/SignInBonusModal.tsx
//
// The startup sign-in pitch. Shown at most once per app session, from
// screens/HomeScreen.tsx's mount effect, only to a device that is both
// anonymous and has not already spent the bonus — see
// state/signInPitchStore.ts (the "once per session" half) and
// commerce/signIn.ts's `hasClaimedSignInBonus` (the "already spent" half).
// This component itself has no opinion on any of that; it only renders
// what it's told to and drives the real sign-in flow when tapped.
//
// The layout — a centred card over a dimmed backdrop, rounded corners, a
// small circular close button top-right, left-aligned copy (a short line, a
// big bold number with a bolt glyph, a label, a muted secondary line), and
// a full-width CTA — nods to a reward-pitch pattern common elsewhere, but
// the palette is PhotoPilot's own: `design/colors.ts`'s `gradients.reward`
// fades the app's one accent (`ember`) into its paywall's dark ground
// (`stagePaywall`), and the CTA is a plain `PrimaryButton` (solid ember,
// same as every other primary action) rather than a second gradient. An
// earlier version borrowed a pink/violet gradient straight from a
// competitor's screenshot; this replaces that with the app's own two tones.
//
// The copy is also deliberately NOT the common "come back tomorrow for your
// daily N credits" pitch — PhotoPilot's sign-in bonus is a ONE-TIME grant
// (commerce/pricing.ts's SIGNIN_BONUS_CREDITS), so the secondary line says
// that plainly instead of implying a recurring grant that doesn't exist.
import React, { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, gradients, radii, touch } from '../index';
import { shadow } from '../elevation';
import { AppText } from './AppText';
import { PrimaryButton } from './PrimaryButton';
import { BoltIcon } from '../icons/bolt';
import { CloseIcon } from '../icons/close';
import {
  isSignInCancelled,
  signInWithApple,
  signInWithGoogle,
  type SignInOutcome,
} from '../../commerce/signIn';
import { SIGNIN_BONUS_CREDITS } from '../../commerce/pricing';
import { useToastStore } from '../../state/toastStore';

interface SignInBonusModalProps {
  visible: boolean;
  /** The X button, or a tap on the backdrop. Does not itself record
   *  "dismissed" anywhere — HomeScreen's mount effect already marked the
   *  session latch the moment it decided to show this, so this callback
   *  only needs to hide it. */
  onClose: () => void;
  /** Fires once the sign-in actually completes. The modal does not hide
   *  itself on success — the caller is the single place deciding
   *  visibility, so it also gets to decide what "done" does. */
  onSignedIn?: (outcome: SignInOutcome) => void;
}

export function SignInBonusModal({ visible, onClose, onSignedIn }: SignInBonusModalProps) {
  const [signingIn, setSigningIn] = useState(false);
  const showToast = useToastStore((s) => s.show);

  // The exact same underlying sign-in call as ProfileScreen's "Sign in"
  // row and PaywallScreen's bonus card — commerce/signIn.ts's
  // signInWithApple/signInWithGoogle, chosen by platform the same way both
  // of those screens already choose it. Deliberately no second, parallel
  // sign-in code path: this wrapper only adds this modal's own busy/toast
  // handling around the one shared flow.
  async function signIn() {
    if (signingIn) return;
    setSigningIn(true);
    try {
      const outcome =
        Platform.OS === 'ios' ? await signInWithApple() : await signInWithGoogle();
      showToast(
        outcome.bonusGranted
          ? `Signed in — +${SIGNIN_BONUS_CREDITS} bonus credits.`
          : 'Signed in.',
      );
      onSignedIn?.(outcome);
    } catch (error) {
      if (!isSignInCancelled(error)) showToast('Sign-in could not be completed.', 'error');
    } finally {
      setSigningIn(false);
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />

        <LinearGradient
          colors={gradients.reward}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.card}
        >
          <AppText variant="body" color={colors.boneSecondary} style={styles.eyebrow}>
            Here is your initial
          </AppText>

          <View style={styles.numberRow}>
            <AppText variant="cta" color={colors.bone} style={styles.number}>
              {SIGNIN_BONUS_CREDITS}
            </AppText>
            <BoltIcon size={22} />
          </View>

          <AppText variant="rowSemi" color={colors.bone} style={styles.label}>
            Free credits
          </AppText>
          <AppText variant="fine" color={colors.boneSecondary} style={styles.secondary}>
            One-time bonus for creating an account. It stays with you across
            devices, and like every credit it is cleared when your next
            subscription allowance lands.
          </AppText>

          <PrimaryButton
            label={signingIn ? 'Signing in…' : 'Sign in for free credits'}
            onPress={signIn}
            disabled={signingIn}
            surface="paywall"
            style={styles.cta}
            accessibilityLabel={`Sign in and get ${SIGNIN_BONUS_CREDITS} free credits`}
            accessibilityHint="Signs in with Apple or Google"
          />

          {/* Last, so it is on top: absolutely positioned over the corner,
              it shares that spot with the full-width eyebrow line, and a
              later sibling takes the touch. Placed first, the X looked
              right and could not be pressed. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            accessibilityHint="Dismisses this offer"
            hitSlop={6}
            style={styles.closeButton}
            onPress={onClose}
          >
            <CloseIcon size={14} />
          </Pressable>
        </LinearGradient>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.scrim,
  },
  card: {
    width: '85%',
    borderRadius: radii.sheetFloat,
    paddingTop: 24,
    paddingHorizontal: 24,
    paddingBottom: 22,
    // Elevation off the dimmed backdrop — every other floating sheet in the
    // app gets one; this borrowed the reference's flat card and had none.
    boxShadow: shadow.toast,
  },
  closeButton: {
    // Same 44x44 / pill / paywallClose treatment as PaywallScreen's own
    // close button (screens/PaywallScreen.tsx's `close` style) rather than
    // this modal's original one-off 28x28 glass circle, which sat under the
    // 44pt minimum touch target every other circular icon button here uses.
    position: 'absolute',
    top: 10,
    right: 10,
    width: touch.circle,
    height: touch.circle,
    borderRadius: radii.pill,
    backgroundColor: colors.paywallClose,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyebrow: {
    fontSize: 15,
    lineHeight: 20,
  },
  numberRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    marginTop: 6,
  },
  number: {
    // No existing token for a display-size number — nothing else in the app
    // shows one this large — so this stays a deliberate one-off.
    fontSize: 68,
    lineHeight: 68,
  },
  label: {
    marginTop: 2,
  },
  secondary: {
    marginTop: 8,
    maxWidth: 250,
  },
  cta: {
    marginTop: 22,
  },
});
