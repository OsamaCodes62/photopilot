// mobile/src/screens/SignInEmailScreen.tsx
//
// The second of two stacked sign-in cards: the only one that needs a
// keyboard, which is why it gets a card to itself. Pushed above SignIn
// (app/routes.ts) so iOS gives the pair its native stacked-sheet
// transition — the chooser recedes and rounds behind this one.
//
// Layout, field states, keyboard behaviour and errors follow
// Design/design_handoff_sign_in (high fidelity, pt at 402×874). The flow is
// the same as before the redesign:
//
//   * back  -> the chooser, for someone who decides they want Apple or
//              Google after all: goBack() when this card was pushed from it
//              (the usual way in), replace('SignIn') when it was opened on
//              its own (Profile's "Create account").
//   * close -> closeSignInModal(), which pops every sign-in card. Closing
//              is closing; it never drops the user onto the chooser.
//
// Three modes on one card — sign in, create an account, reset a password.
// There used to be one "Continue" that tried sign-in and fell back to
// sign-up on ANY failure, so a returning user who mistyped their password
// was told to "check your email to confirm your account". Supabase answers a
// wrong password and an unknown address identically (it does not reveal
// which addresses exist), so the only way to tell the two apart is for the
// person to say which they meant. The handoff draws sign-in; sign-up and
// reset reuse its fields and button.
//
// It opens in whichever mode it is asked for: sign-in from the chooser's
// "Continue with email" (that is the "Sign in" path), sign-up from Profile's
// "Create account", and sign-up when no mode is given. The footer is the
// handoff's either way round — "New to PhotoPilot? / Create an account"
// under sign-in, "Already have an account? / Sign in" under sign-up — so
// switching is one tap from both. Both modes also carry a "Sign in / Sign
// up with Apple or Google" link back to the chooser, whose provider buttons
// do both jobs; the providers stay there rather than crowding this form.
//
// After "Create account" or "Forgot password?", the card waits for the
// 6-digit code the email carries (backend app/services/auth_email.py). The
// email's link does the same thing, but only on this phone; the code works
// wherever the person reads their email.
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { family } from '../design/type';
import { AuthTextField } from '../design/components/AuthTextField';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { CloseIcon } from '../design/icons/close';
import { AlertCircleIcon } from '../design/icons/authField';
import { LinearGradient } from 'expo-linear-gradient';
import { initialsFor } from '../domain/initials';
import { closeSignInModal } from '../app/closeCommercialModal';
import { navigate } from '../app/navigationRef';
import {
  EmailNotConfirmedError,
  InvalidCredentialsError,
  PASSWORD_RULE,
  passwordMeetsPolicy,
  resendConfirmationEmail,
  sendPasswordReset,
  signInWithEmail,
  signUpWithEmail,
  verifyEmailCode,
} from '../commerce/signIn';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'SignInEmail'>;

type Mode = 'signIn' | 'signUp' | 'reset';
/** The way back to the chooser, whose one Google (and, on iOS, Apple)
 *  button both signs in and creates the account — there is no separate
 *  provider sign-up. Apple only on iOS: expo-apple-authentication has no
 *  Android side, so the chooser offers Google alone there. */
const PROVIDERS = Platform.OS === 'ios' ? 'Apple or Google' : 'Google';
const PROVIDER_LINK = {
  signIn: `Sign in with ${PROVIDERS}`,
  signUp: `Sign up with ${PROVIDERS}`,
} as const;

// The handoff's tokens. Local rather than in design/colors.ts: this sheet is
// the only surface drawn from them, and a few (#131211, #1C1B1A, #262422,
// the coral error) exist nowhere else in the app.
const T = {
  sheet: '#131211',
  bone: '#F7F4EF',
  bone75: 'rgba(247,244,239,0.75)',
  bone60: 'rgba(247,244,239,0.6)',
  bone50: 'rgba(247,244,239,0.5)',
  bone45: 'rgba(247,244,239,0.45)',
  bone38: 'rgba(247,244,239,0.38)',
  hairline: 'rgba(247,244,239,0.1)',
  outline: 'rgba(247,244,239,0.14)',
  headerButton: 'rgba(247,244,239,0.07)',
  grabber: 'rgba(247,244,239,0.2)',
  ember: '#C25A2E',
  emberLight: '#D4703E',
  emberInk: '#FFF7F2',
  disabled: '#262422',
  error: '#EC7A6E',
} as const;

const EMAIL = /^\S+@\S+\.\S+$/;
/** Matches the Supabase project's "Email OTP Expiration" (600s) and what
 *  the email says (backend app/services/email_template.py). */
const CODE_VALID_SECONDS = 10 * 60;

/** Where "open your inbox" goes. iOS has Mail built in; Gmail is the other
 *  app most people read on. A missing app falls back to Gmail on the web.
 *  Android has no `googlegmail://` scheme (that is iOS only), so it asks the
 *  system for whatever email app the person has set up instead. */
const MAIL_APPS: { label: string; url?: string; inbox?: boolean; web?: string }[] =
  Platform.OS === 'ios'
    ? [
        { label: 'Open Mail', url: 'message://' },
        { label: 'Open Gmail', url: 'googlegmail://', web: 'https://mail.google.com' },
      ]
    : [{ label: 'Open email app', inbox: true, web: 'https://mail.google.com' }];

/** The system's "open the email app" intent. Loaded on demand so a build
 *  without the native module, and the iOS path, never touch it. */
async function openAndroidInbox() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const IntentLauncher = require('expo-intent-launcher') as typeof import('expo-intent-launcher');
  await IntentLauncher.startActivityAsync('android.intent.action.MAIN', {
    category: 'android.intent.category.APP_EMAIL',
    flags: 0x10000000, // FLAG_ACTIVITY_NEW_TASK
  });
}

export async function openMailApp(app: (typeof MAIL_APPS)[number]) {
  try {
    if (app.inbox) await openAndroidInbox();
    else if (app.url) await Linking.openURL(app.url);
  } catch {
    if (app.web) await Linking.openURL(app.web).catch(() => undefined);
  }
}

/** A reset never says whether the address has an account. */
function codeStepBody(purpose: 'signup' | 'recovery', email: string): string {
  const sent =
    purpose === 'recovery'
      ? `If there is an account for ${email}, we sent it a 6-digit code.`
      : `We sent a 6-digit code to ${email}.`;
  return `${sent} Enter it below, or open the link in the email on this phone.`;
}

function formatRemaining(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
const TERMS_URL = process.env.EXPO_PUBLIC_TERMS_URL;
const PRIVACY_URL = process.env.EXPO_PUBLIC_PRIVACY_URL;

const COPY: Record<Mode, { title: string; body: string; action: string; busy: string }> = {
  signIn: {
    title: 'Sign in with email',
    body: 'Use the email and password you signed up with.',
    action: 'Sign in',
    busy: 'Signing in…',
  },
  signUp: {
    title: 'Create your account',
    // Design/design_handoff_profile 4h. The password rule is still said
    // before a request is refused — on submit, in the helper row.
    body: 'Your name appears on your profile.',
    action: 'Create account',
    busy: 'Creating your account…',
  },
  reset: {
    title: 'Reset your password',
    body: "Enter your email and we'll send you a code to choose a new password.",
    action: 'Send reset link',
    busy: 'Sending…',
  },
};

export function SignInEmailScreen({ navigation, route }: Props) {
  const [mode, setMode] = useState<Mode>(route.params?.mode ?? 'signUp');
  /** Sign-up only, and optional: the initials fall back to the email's
   *  first letter without it (Design/design_handoff_profile 4h). */
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  /** Coral, with the alert glyph: something went wrong. */
  const [error, setError] = useState<string | null>(null);
  /** Both fields in the error state — a refused email + password only. */
  const [fieldsError, setFieldsError] = useState(false);
  /** Neutral: what happens next ("we emailed a code…"). */
  const [notice, setNotice] = useState<string | null>(null);
  /** Offer to resend the code — after a sign-up, a reset, or a sign-in
   *  refused because the address was never confirmed. */
  const [canResend, setCanResend] = useState(false);
  /** Set once an email with a code has gone out: which code the field takes. */
  const [awaitingCode, setAwaitingCode] = useState<'signup' | 'recovery' | null>(null);
  const [code, setCode] = useState('');
  /** When the last code went out, for the expiry countdown. Null when the
   *  step was reached without one being sent (an unconfirmed sign-in). */
  const [codeSentAt, setCodeSentAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [keyboardUp, setKeyboardUp] = useState(false);
  const nameRef = useRef<TextInput>(null);
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const codeRef = useRef<TextInput>(null);
  const copy = COPY[mode];

  // The footer (divider, Create an account, terms) is hidden while the
  // keyboard is up, so the fields, Forgot password and the button stay above
  // it without scrolling.
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardUp(true)
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardUp(false)
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (codeSentAt === null) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [codeSentAt]);
  const secondsLeft =
    codeSentAt === null
      ? null
      : Math.max(0, CODE_VALID_SECONDS - Math.floor((now - codeSentAt) / 1000));

  function backToChooser() {
    const { routes } = navigation.getState();
    if (routes[routes.length - 2]?.name === 'SignIn') navigation.goBack();
    else navigation.replace('SignIn');
  }

  function startCodeStep(purpose: 'signup' | 'recovery') {
    setAwaitingCode(purpose);
    setCanResend(true);
    setCodeSentAt(Date.now());
  }

  const normalizedEmail = email.trim().toLowerCase();
  const emailValid = EMAIL.test(normalizedEmail);
  const ready = awaitingCode
    ? /^\d{6}$/.test(code.trim())
    : emailValid && (mode === 'reset' || password.length > 0);

  function clearError() {
    if (error || fieldsError) {
      setError(null);
      setFieldsError(false);
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setFieldsError(false);
    setNotice(null);
    setCanResend(false);
    setAwaitingCode(null);
    setCodeSentAt(null);
    setCode('');
  }

  async function submit() {
    if (busy) return;
    if (!emailValid) {
      setError('Enter a valid email address.');
      emailRef.current?.focus();
      return;
    }
    if (mode === 'signIn' && password.length === 0) {
      setError('Enter your password.');
      passwordRef.current?.focus();
      return;
    }
    if (mode === 'signUp' && !passwordMeetsPolicy(password)) {
      setError(PASSWORD_RULE);
      passwordRef.current?.focus();
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    setFieldsError(false);
    setNotice(null);
    setCanResend(false);
    try {
      if (mode === 'signIn') {
        await signInWithEmail(normalizedEmail, password);
        closeSignInModal(navigation);
      } else if (mode === 'signUp') {
        if (await signUpWithEmail(normalizedEmail, password, name)) {
          closeSignInModal(navigation);
        } else {
          startCodeStep('signup');
        }
      } else {
        await sendPasswordReset(normalizedEmail);
        startCodeStep('recovery');
      }
    } catch (e) {
      // The input stays; the button is usable again. Wrong credentials mark
      // both fields; everything else (offline, too many attempts) is the
      // message alone, in the same row.
      setError(e instanceof Error ? e.message : 'Email sign-in could not be completed.');
      setFieldsError(e instanceof InvalidCredentialsError);
      if (e instanceof EmailNotConfirmedError) {
        setAwaitingCode('signup');
        setCanResend(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmCode() {
    if (busy || !awaitingCode) return;
    if (!/^\d{6}$/.test(code.trim())) {
      setError('Enter the 6-digit code from the email.');
      codeRef.current?.focus();
      return;
    }
    Keyboard.dismiss();
    setBusy(true);
    setError(null);
    try {
      const outcome = await verifyEmailCode(normalizedEmail, code.trim(), awaitingCode);
      closeSignInModal(navigation);
      if (outcome === 'passwordReset') navigate('SetNewPassword');
    } catch (e) {
      setError(e instanceof Error ? e.message : "That code didn't work.");
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    if (busy) return;
    setBusy(true);
    try {
      if (awaitingCode === 'recovery') await sendPasswordReset(normalizedEmail);
      else await resendConfirmationEmail(normalizedEmail);
      setError(null);
      setNotice('Sent a new code. Check your inbox, and your spam folder.');
      setCodeSentAt(Date.now());
      setCode('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The email could not be sent.');
    } finally {
      setBusy(false);
    }
  }

  const actionLabel = awaitingCode
    ? busy
      ? 'Checking…'
      : awaitingCode === 'signup'
        ? 'Confirm email'
        : 'Continue'
    : busy
      ? copy.busy
      : copy.action;
  const showFooter = mode !== 'reset' && !awaitingCode && !keyboardUp;
  const footer =
    mode === 'signIn'
      ? { prompt: 'New to PhotoPilot?', action: 'Create an account', to: 'signUp' as const }
      : { prompt: 'Already have an account?', action: 'Sign in', to: 'signIn' as const };

  return (
    <SafeAreaView style={styles.screen} edges={['bottom']}>
      <View style={styles.grabberBand}>
        <View style={styles.grabber} />
      </View>
      <View style={styles.header}>
        <HeaderButton label="Back to Apple and Google sign-in" disabled={busy} onPress={backToChooser}>
          <ChevronBackIcon size={15} color={T.bone} />
        </HeaderButton>
        <HeaderButton label="Close sign in" disabled={busy} onPress={() => closeSignInModal(navigation)}>
          <CloseIcon size={14} color={T.bone} />
        </HeaderButton>
      </View>

      {/* `automaticallyAdjustKeyboardInsets` rather than a
          KeyboardAvoidingView: this is a `presentation: 'modal'` sheet, so
          its frame does not start at the window origin and a KAV would need
          a keyboardVerticalOffset equal to the sheet's top inset — a number
          nothing here can know. UIKit knows the real frame. */}
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        showsVerticalScrollIndicator={false}
      >
        {/* Tapping outside the fields dismisses the keyboard. */}
        <Pressable accessible={false} onPress={Keyboard.dismiss} style={styles.body}>
          <Text accessibilityRole="header" style={styles.title}>
            {awaitingCode ? 'Check your email' : copy.title}
          </Text>
          <Text style={styles.subtitle}>
            {awaitingCode ? codeStepBody(awaitingCode, normalizedEmail) : copy.body}
          </Text>

          <View style={styles.fields}>
            {awaitingCode ? (
              <AuthTextField
                ref={codeRef}
                icon="mail"
                label="Code from the email"
                value={code}
                onChangeText={(v) => {
                  setCode(v);
                  clearError();
                }}
                autoFocus
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                maxLength={6}
                returnKeyType="done"
                onSubmitEditing={confirmCode}
                editable={!busy}
                error={Boolean(error)}
              />
            ) : (
              <>
                {mode === 'signUp' && (
                  <AuthTextField
                    ref={nameRef}
                    icon="none"
                    leading={<InitialsPreview initials={initialsFor(name, normalizedEmail)} />}
                    label="Name"
                    value={name}
                    onChangeText={(v) => {
                      setName(v);
                      clearError();
                    }}
                    autoCapitalize="words"
                    autoCorrect={false}
                    autoComplete="name"
                    textContentType="name"
                    maxLength={80}
                    returnKeyType="next"
                    submitBehavior="submit"
                    onSubmitEditing={() => emailRef.current?.focus()}
                    editable={!busy}
                  />
                )}
                <AuthTextField
                  ref={emailRef}
                  icon="mail"
                  label="Email"
                  value={email}
                  onChangeText={(v) => {
                    setEmail(v);
                    clearError();
                  }}
                  valid={emailValid}
                  error={fieldsError}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  textContentType="username"
                  keyboardType="email-address"
                  returnKeyType={mode === 'reset' ? 'send' : 'next'}
                  // `submit`, not the default blur: the return key moves on to
                  // the password without dropping and re-raising the keyboard.
                  submitBehavior="submit"
                  onSubmitEditing={() => (mode === 'reset' ? submit() : passwordRef.current?.focus())}
                  editable={!busy}
                />
                {mode !== 'reset' && (
                  <AuthTextField
                    ref={passwordRef}
                    icon="lock"
                    label="Password"
                    secure
                    value={password}
                    onChangeText={(v) => {
                      setPassword(v);
                      clearError();
                    }}
                    error={fieldsError}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'}
                    textContentType={mode === 'signUp' ? 'newPassword' : 'password'}
                    returnKeyType="go"
                    onSubmitEditing={submit}
                    editable={!busy}
                  />
                )}
              </>
            )}
          </View>

          <View style={styles.helperRow}>
            <View style={styles.helperMessage}>
              {!error && !notice && mode === 'signUp' && !awaitingCode ? (
                <Text style={styles.notice}>The circle shows your initials until you add a photo.</Text>
              ) : error ? (
                <View style={styles.errorRow} accessibilityRole="alert">
                  <AlertCircleIcon size={14} />
                  <Text style={styles.errorText}>{error}</Text>
                </View>
              ) : awaitingCode && secondsLeft !== null ? (
                secondsLeft > 0 ? (
                  <Text style={styles.notice} accessibilityLiveRegion="polite">
                    {notice ? `${notice} ` : ''}Code expires in {formatRemaining(secondsLeft)}
                  </Text>
                ) : (
                  <View style={styles.errorRow} accessibilityRole="alert">
                    <AlertCircleIcon size={14} />
                    <Text style={styles.errorText}>This code has expired. Send a new one.</Text>
                  </View>
                )
              ) : notice ? (
                <Text style={styles.notice}>{notice}</Text>
              ) : null}
            </View>
            {mode === 'signIn' && !awaitingCode && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Forgot password?"
                hitSlop={8}
                disabled={busy}
                onPress={() => switchMode('reset')}
                style={({ pressed }) => [styles.forgot, pressed && styles.pressed]}
              >
                <Text style={styles.link}>Forgot password?</Text>
              </Pressable>
            )}
          </View>

          <SubmitButton
            label={actionLabel}
            ready={ready}
            busy={busy}
            onPress={() => {
              if (awaitingCode) void confirmCode();
              else void submit();
            }}
          />

          {awaitingCode && (
            <View style={styles.mailApps}>
              {MAIL_APPS.map((app) => (
                <Pressable
                  key={app.url}
                  accessibilityRole="button"
                  accessibilityLabel={app.label}
                  onPress={() => void openMailApp(app)}
                  style={({ pressed }) => [styles.mailButton, pressed && styles.pressed]}
                >
                  <Text style={styles.createLabel}>{app.label}</Text>
                </Pressable>
              ))}
            </View>
          )}

          <View style={styles.secondaryLinks}>
            {mode !== 'reset' && !awaitingCode && (
              <TextLink label={PROVIDER_LINK[mode]} onPress={backToChooser} disabled={busy} accent />
            )}
            {canResend && <TextLink label="Send a new code" onPress={resend} disabled={busy} />}
            {(mode === 'reset' || (mode === 'signUp' && awaitingCode)) && (
              <TextLink label="Back to sign in" onPress={() => switchMode('signIn')} disabled={busy} />
            )}
          </View>

          {showFooter && (
            <View style={styles.footer}>
              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>{footer.prompt}</Text>
                <View style={styles.dividerLine} />
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={footer.action}
                disabled={busy}
                onPress={() => switchMode(footer.to)}
                style={({ pressed }) => [styles.createButton, pressed && styles.pressed]}
              >
                <Text style={styles.createLabel}>{footer.action}</Text>
              </Pressable>
              <Text style={styles.terms}>
                By continuing, you agree to PhotoPilot{"'"}s{' '}
                <LegalLink label="Terms" url={TERMS_URL} /> and{' '}
                <LegalLink label="Privacy Policy" url={PRIVACY_URL} />.
              </Text>
            </View>
          )}
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

/** The 30pt gradient circle inside the Name field: the initials the profile
 *  will show, live as they are typed. */
function InitialsPreview({ initials }: { initials: string }) {
  return (
    <LinearGradient
      colors={[T.ember, '#EFA27A']}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.initials}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text allowFontScaling={false} style={styles.initialsText}>
        {initials}
      </Text>
    </LinearGradient>
  );
}

function HeaderButton({
  label,
  disabled,
  onPress,
  children,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

/** Disabled-looking until the form is complete, but still pressable: the
 *  press then points at the first invalid field (the screen's `submit`
 *  does the focusing) instead of doing nothing. */
function SubmitButton({
  label,
  ready,
  busy,
  onPress,
}: {
  label: string;
  ready: boolean;
  busy: boolean;
  onPress: () => void;
}) {
  const lit = ready || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !ready, busy }}
      disabled={busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.submit,
        lit ? styles.submitReady : styles.submitIdle,
        pressed && lit && styles.pressedScale,
      ]}
    >
      {busy && <ActivityIndicator size="small" color={T.emberInk} />}
      <Text style={[styles.submitLabel, { color: lit ? T.emberInk : T.bone38 }]}>{label}</Text>
    </Pressable>
  );
}

function TextLink({
  label,
  onPress,
  disabled,
  accent = false,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  /** Ember, like "Forgot password?", for a way out of the form rather than a step within it. */
  accent?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.textLink, pressed && styles.pressed]}
    >
      <Text style={accent ? styles.link : styles.textLinkLabel}>{label}</Text>
    </Pressable>
  );
}

/** Underlined, and a link only when the build has the URL. */
function LegalLink({ label, url }: { label: string; url: string | undefined }) {
  if (!url) return <Text style={styles.termsLink}>{label}</Text>;
  return (
    <Text accessibilityRole="link" style={styles.termsLink} onPress={() => void Linking.openURL(url)}>
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: T.sheet,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.06)',
  },
  grabberBand: { height: 22, alignItems: 'center', justifyContent: 'center' },
  grabber: { width: 36, height: 5, borderRadius: 3, backgroundColor: T.grabber },
  header: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
  },
  headerButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: T.headerButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { flexGrow: 1, paddingHorizontal: 24 },
  body: { flexGrow: 1 },
  title: {
    marginTop: 20,
    fontFamily: family.sansMedium,
    fontSize: 32,
    lineHeight: 36,
    letterSpacing: -0.64,
    color: T.bone,
  },
  subtitle: {
    marginTop: 8,
    fontFamily: family.sans,
    fontSize: 15.5,
    lineHeight: 22.5,
    color: T.bone60,
  },
  fields: { marginTop: 26, gap: 12 },
  helperRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 6,
  },
  helperMessage: { flex: 1 },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  errorText: { flexShrink: 1, fontFamily: family.sans, fontSize: 13.5, lineHeight: 18, color: T.error },
  notice: { fontFamily: family.sans, fontSize: 13.5, lineHeight: 19, color: T.bone60 },
  forgot: { minHeight: 32, justifyContent: 'center' },
  link: { fontFamily: family.sans, fontSize: 14, color: T.emberLight },
  submit: {
    marginTop: 4,
    height: 56,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  submitIdle: { backgroundColor: T.disabled },
  submitReady: { backgroundColor: T.ember, boxShadow: '0px 10px 30px rgba(194,90,46,0.24)' },
  submitLabel: { fontFamily: family.sansMedium, fontSize: 17 },
  secondaryLinks: { alignItems: 'center', gap: 4, marginTop: 12 },
  mailApps: { flexDirection: 'row', gap: 12, marginTop: 12 },
  mailButton: {
    flex: 1,
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: T.outline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textLink: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  textLinkLabel: { fontFamily: family.sans, fontSize: 14, color: T.bone60 },
  // 104pt from the sheet's bottom edge in the handoff; the SafeAreaView
  // already contributes the home-indicator inset (~34pt on iPhone 17).
  footer: { marginTop: 'auto', paddingTop: 24, paddingBottom: 70 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dividerLine: { flex: 1, height: 1, backgroundColor: T.hairline },
  dividerText: { fontFamily: family.sans, fontSize: 13.5, color: T.bone50 },
  createButton: {
    marginTop: 18,
    height: 54,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: T.outline,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createLabel: { fontFamily: family.sans, fontSize: 16.5, color: T.bone },
  terms: {
    marginTop: 18,
    alignSelf: 'center',
    maxWidth: 290,
    textAlign: 'center',
    fontFamily: family.sans,
    fontSize: 12.5,
    lineHeight: 18.75,
    color: T.bone45,
  },
  termsLink: { color: T.bone75, textDecorationLine: 'underline' },
  initials: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  initialsText: { fontFamily: family.sansSemi, fontWeight: '600', fontSize: 12.5, color: T.emberInk, includeFontPadding: false },
  pressed: { opacity: 0.6 },
  pressedScale: { transform: [{ scale: 0.98 }] },
});
