// mobile/src/commerce/signIn.ts
//
// Sign in with Apple / Google, and the single piece of plumbing both funnel
// through (accounts spec decisions #1, #3, #4, #6): verify with the
// provider's native SDK, exchange the resulting token with the backend
// (which resolves-or-creates the account and, on a device's first sign-in,
// migrates its balance — see backend/app/services/identity.py), adopt the
// returned session (`SessionManager.completeSignIn`), and re-point
// RevenueCat's identity at the account (`Purchases.logIn`).
//
// Both the Paywall's "Buy" flow (decision #3: sign in first, THEN purchase —
// see buyOffer in commerce/purchases.ts, which calls signInIfNeeded below)
// and the standalone "Sign in and get bonus credits" CTA (decision #4, on
// Profile and/or Paywall) call the exact same functions here — there is
// deliberately no second code path.
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { sharedSession } from '../ai/sessionInstance';
import { useEntitlementStore } from '../state/entitlementStore';
import { refreshEntitlement } from './entitlement';
import { forgetProfile, refreshProfile, restoreCachedProfile } from './profile';
import { fetchMe, invalidateMe } from './me';
import { retryOnceOnConnectionLoss } from './retryOnConnectionLoss';
import { googleIosClientId, googleWebClientId, supabase } from './supabase';
import { ensureUrlPolyfill } from './urlPolyfill';

/** supabase-js's own `isAuthRetryableFetchError`, by name — importing the
 *  helper would load all of supabase-js at launch just to read one field. */
function isAuthRetryableFetchError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AuthRetryableFetchError';
}

/** Client-side mirror of the backend's `User.signup_bonus_claimed`
 *  (backend/app/db/models.py) — set the moment a sign-in response reports
 *  `bonus_granted: true`, and read by `hasClaimedSignInBonus` below. It is
 *  durable (survives sign-out and app restarts) on purpose: decision #6
 *  means a device can go back to anonymous after sign-out while the bonus
 *  it already spent stays spent, so callers deciding whether it's worth
 *  PITCHING the bonus (screens/HomeScreen.tsx's startup modal) must not use
 *  `useAccountStore`'s `userId` for that — an anonymous device can still
 *  have claimed it. `@photopilot/` prefix is deliberate: it puts this key
 *  inside persistence/accountWipe.ts's existing prefix-swept allow-list, so
 *  deleting the account clears it too and a genuinely new account (a fresh
 *  sign-in after deletion) is not wrongly told it already claimed a bonus
 *  the new account never had. */
const SIGNUP_BONUS_CLAIMED_KEY = '@photopilot/signup_bonus_claimed';

/** See `SIGNUP_BONUS_CLAIMED_KEY` above. Best-effort: a storage failure
 *  reads as "not claimed", which at worst re-shows the pitch once more —
 *  the safe direction to fail in, since the server is what actually
 *  refuses to grant the bonus twice. */
export async function hasClaimedSignInBonus(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(SIGNUP_BONUS_CLAIMED_KEY)) === 'true';
  } catch {
    return false;
  }
}

export type SignInProvider = 'apple' | 'google';

/** True for "the person dismissed the sign-in sheet", across both SDKs'
 *  different error shapes — `expo-apple-authentication` rejects with
 *  `code: 'ERR_REQUEST_CANCELED'`, `@react-native-google-signin/google-signin`
 *  with `code` equal to its own `statusCodes.SIGN_IN_CANCELLED` (`'-5'` on
 *  iOS, `'12501'` on Android in the SDK's own values). Callers use this to
 *  treat a cancelled sign-in the same way a cancelled purchase is already
 *  treated — no error banner. */
export function isSignInCancelled(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === 'ERR_REQUEST_CANCELED' || code === '-5' || code === '12501';
}

interface AccountState {
  /** `null` while anonymous. Screens read this to decide whether to show
   *  "Sign in" or an account row — hydrated once at startup/mount via
   *  `hydrateAccountState`, then kept current by every sign-in/out call. */
  userId: string | null;
  setUserId(userId: string | null): void;
}

export const useAccountStore = create<AccountState>((set) => ({
  userId: null,
  setUserId(userId) {
    set({ userId });
  },
}));

// The single shared `SessionManager` (ai/sessionInstance.ts) — see its
// module comment. `completeSignIn` below writes the new user token onto
// THIS instance, which is exactly the instance every other commerce/*
// module's `session` now also points at.
const session = sharedSession;

// Keeps a signed-in person signed in past the backend's fifteen-minute user
// token: `SessionManager` re-exchanges the Supabase session, which lasts as
// long as its refresh token does. Registered at import, and App.tsx imports
// this module at startup, so it is in place before the first request.
session?.setUserSessionRenewal({
  async supabaseAccessToken() {
    let client;
    try {
      client = supabase();
    } catch {
      return null; // Not configured in this build: there is no session to renew.
    }
    // Refreshes an expired access token with the stored refresh token.
    const { data, error } = await client.auth.getSession();
    if (data.session) return data.session.access_token;
    if (error && isAuthRetryableFetchError(error)) throw error;
    return null;
  },
  onEnded(deviceId) {
    invalidateMe();
    useAccountStore.getState().setUserId(null);
    void forgetProfile();
    void (async () => {
      await signOutOfProviders();
      try {
        const Purchases = (await import('react-native-purchases')).default;
        await Purchases.logIn(deviceId);
      } catch {
        // Best-effort, as in `signOut` below.
      }
    })();
  },
});

export interface SignInOutcome {
  userId: string;
  credits: number;
  subscribed: boolean;
  /** True exactly on the response that just granted the one-time sign-in
   *  bonus — callers use this to show a one-time "+N credits" toast, with N
   *  from commerce/pricing.SIGNIN_BONUS_CREDITS. */
  bonusGranted: boolean;
}

/** Read the current sign-in state from storage (it may have been set by a
 *  sign-in completed in an earlier app session, or — because storage is
 *  shared process-wide, see `SessionManager.getValidToken`'s comment — by a
 *  different part of the app just now). Call once on the app's root screen
 *  and again whenever a screen that shows sign-in state mounts. */
export async function hydrateAccountState(): Promise<void> {
  const userId = (await session?.getUserId()) ?? null;
  useAccountStore.getState().setUserId(userId);
  if (userId) {
    // The name and initials from the last visit, then the server's answer —
    // a recent one is good enough: every screen that shows the account calls
    // this on mount, and they should share one request, not make one each.
    await restoreCachedProfile();
    void refreshProfile({ maxAgeMs: 30_000 }).catch(() => undefined);
  } else {
    await forgetProfile();
  }
}

async function api(path: string, body: unknown): Promise<Response> {
  if (!session) throw new Error('PhotoPilot API is not configured.');
  // Every caller is a sign-in exchange, which is safe to send twice.
  const response = await retryOnceOnConnectionLoss(() =>
    session.authenticatedFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  );
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error?.message ?? 'Sign-in could not be completed.');
  }
  return response;
}

async function completeSignIn(path: string, body: unknown): Promise<SignInOutcome> {
  const data = await (await api(path, body)).json();
  invalidateMe(); // a new identity: nothing cached for the old one applies
  await session!.completeSignIn({
    token: data.token,
    expiresIn: data.expires_in,
    userId: data.user_id,
    deviceId: data.device_id,
  });

  // RevenueCat's appUserID becomes the account from here on (decision #1).
  // `Purchases.configure` is idempotent to call again with the same key but
  // `logIn` is the documented way to re-key an already-configured instance —
  // `commerce/purchases.ts`'s `initialize()` guards `configure` with its own
  // `configured` flag, so this only ever calls `logIn`.
  try {
    const Purchases = (await import('react-native-purchases')).default;
    await Purchases.logIn(data.user_id);
  } catch {
    // RevenueCat not configured (no API key in this environment) — the
    // account and its credit balance are still real; only store billing
    // identity linkage is skipped.
  }

  useEntitlementStore.getState().applyServerEntitlement(data.credits, data.subscribed);
  useAccountStore.getState().setUserId(data.user_id);
  // The name, email and photo the Profile tab draws. Not awaited: sign-in is
  // complete without them, and the screens fill in when this lands.
  void refreshProfile().catch(() => undefined);

  if (data.bonus_granted) {
    try {
      await AsyncStorage.setItem(SIGNUP_BONUS_CLAIMED_KEY, 'true');
    } catch {
      // Best-effort — worst case the startup pitch modal reappears once
      // more on a future anonymous session; the server-side balance is
      // already correct regardless.
    }
  }

  return {
    userId: data.user_id,
    credits: data.credits,
    subscribed: data.subscribed,
    bonusGranted: data.bonus_granted,
  };
}

/** `displayName` seeds an account that has no name yet — the backend never
 *  lets it overwrite one (backend app/services/identity.py). */
async function completeSupabaseSignIn(accessToken: string, displayName?: string | null): Promise<SignInOutcome> {
  const name = displayName?.trim();
  return completeSignIn('/v1/auth/supabase', {
    access_token: accessToken,
    ...(name ? { display_name: name.slice(0, 80) } : {}),
  });
}

/** Where Supabase's emails send people back to. Both must be listed in the
 *  Supabase project's Auth → URL Configuration → Redirect URLs. */
export const EMAIL_CONFIRM_REDIRECT = 'photopilot://auth/callback';
export const PASSWORD_RESET_REDIRECT = 'photopilot://auth/reset';

export type AuthLinkOutcome = 'signedIn' | 'passwordReset';

/** The Supabase projects' password policy (Authentication → Providers →
 *  Email): at least 8 characters, with a letter and a digit. Checked here
 *  first so the person hears the rule before a request is refused, not
 *  after. Keep in step with both projects' settings. */
export const PASSWORD_RULE = 'Use at least 8 characters, with a letter and a number.';

export function passwordMeetsPolicy(password: string): boolean {
  return password.length >= 8 && /[A-Za-z]/.test(password) && /\d/.test(password);
}

/** Completes an email link that opened the app. Returns null for any URL
 *  that is not one (the app has other deep links); throws with copy fit to
 *  show when the link is one but cannot be used. */
export async function finishSupabaseCallback(url: string): Promise<AuthLinkOutcome | null> {
  ensureUrlPolyfill(); // RN's own URL has no `host` / `hash`
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const route = `${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
  if (route !== 'auth/callback' && route !== 'auth/reset') return null;

  // Supabase reports an expired or already-used link on the query or, for
  // some errors, the fragment.
  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const failure =
    parsed.searchParams.get('error_description') ?? fragment.get('error_description');
  if (failure) throw new Error(linkFailureMessage(failure));

  // An invite sent from the backend (a tester account, services/
  // test_accounts.py) was not started on this phone, so it cannot use PKCE:
  // Supabase puts the session itself in the fragment instead.
  const accessToken = fragment.get('access_token');
  const refreshToken = fragment.get('refresh_token');
  if (accessToken && refreshToken) {
    const { data, error } = await supabase().auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error || !data.session) throw new Error('That link has expired. Request a new one.');
    await completeSupabaseSignIn(data.session.access_token);
    return 'signedIn';
  }

  const code = parsed.searchParams.get('code');
  if (!code) return null;
  const { data, error } = await supabase().auth.exchangeCodeForSession(code);
  if (error || !data.session) {
    // PKCE ties the link to the device that asked for it; opened anywhere
    // else — a laptop's mail client — it cannot be exchanged.
    throw new Error(
      'That link has expired or was opened on another device. Request a new one in the app.'
    );
  }
  if (route === 'auth/reset') return 'passwordReset';
  await completeSupabaseSignIn(data.session.access_token);
  return 'signedIn';
}

function linkFailureMessage(description: string): string {
  return /expired|invalid/i.test(description)
    ? 'That link has expired. Request a new one in the app.'
    : description;
}

/** Supabase's error codes, in words someone can act on. Unknown codes keep
 *  Supabase's own message, which is at least specific. */
function emailAuthMessage(error: { code?: string; message: string }): string {
  switch (error.code) {
    case 'invalid_credentials':
      return 'Email or password is incorrect.';
    case 'email_not_confirmed':
      return 'Confirm your email first. Check your inbox for the link we sent.';
    case 'weak_password':
      return PASSWORD_RULE;
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many attempts. Wait a minute, then try again.';
    case 'same_password':
      return 'Choose a password you have not used before.';
    default:
      return error.message;
  }
}

/** Set on errors whose fix is a fresh confirmation email. */
export class EmailNotConfirmedError extends Error {}

/** A refused email + password. The sign-in sheet marks BOTH fields: which
 *  one was wrong is exactly what the UI must not reveal. */
export class InvalidCredentialsError extends Error {}

/** `expo-apple-authentication`'s native flow — the one Expo SDK 54 ships
 *  (`expo-apple-authentication`, not a web/Services-ID redirect), which is
 *  what makes the identity token's audience the app's own bundle id
 *  (backend/app/services/identity.py verifies against exactly that). */
export async function signInWithApple(): Promise<SignInOutcome> {
  const AppleAuthentication = await import('expo-apple-authentication');
  const available = await AppleAuthentication.isAvailableAsync();
  if (!available) throw new Error('Sign in with Apple is not available on this device.');

  const credential = await AppleAuthentication.signInAsync({
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL,
    ],
  });
  if (!credential.identityToken) {
    throw new Error('Apple did not return an identity token.');
  }
  const { data, error } = await supabase().auth.signInWithIdToken({
    provider: 'apple',
    token: credential.identityToken,
  });
  if (error || !data.session) throw new Error(error?.message ?? 'Apple sign-in did not create a session.');
  // Apple gives the name on the first sign-in only, and never puts it in the
  // identity token, so Supabase never sees it — this is the one chance.
  const fullName = [credential.fullName?.givenName, credential.fullName?.familyName]
    .filter(Boolean)
    .join(' ');
  return completeSupabaseSignIn(data.session.access_token, fullName);
}

let googleConfigured = false;

function configureGoogle(
  GoogleSignin: typeof import('@react-native-google-signin/google-signin').GoogleSignin,
  webClientId: string
): void {
  if (googleConfigured) return;
  // `iosClientId` is ignored on Android; undefined on iOS means the build has
  // no iOS OAuth client, and app.config.js already fails a production iOS
  // build for that.
  GoogleSignin.configure({ webClientId, iosClientId: googleIosClientId(), offlineAccess: false });
  googleConfigured = true;
}

/** `@react-native-google-signin/google-signin` — the Expo-compatible native
 *  Google Sign-In SDK (config-plugin driven; see app.config.js). Configured
 *  lazily, once, from the *Web* OAuth client id — the one
 *  `PHOTOPILOT_GOOGLE_OAUTH_CLIENT_ID` on the backend verifies the resulting
 *  id token's audience against, per Google's own instructions for getting an
 *  id token out of this library on a native platform. */
export async function signInWithGoogle(): Promise<SignInOutcome> {
  const webClientId = googleWebClientId();
  if (!webClientId) throw new Error('Google sign-in is not configured yet.');

  const { GoogleSignin } = await import('@react-native-google-signin/google-signin');
  configureGoogle(GoogleSignin, webClientId);
  await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
  const result = await GoogleSignin.signIn();
  // v13+ nests the payload under `.data`; older releases returned it at the
  // top level. Read defensively rather than pinning to one shape, since this
  // package was added for this feature and its exact installed version can
  // move independently of this file.
  const idToken =
    (result as { data?: { idToken?: string | null } }).data?.idToken ??
    (result as { idToken?: string | null }).idToken;
  if (!idToken) throw new Error('Google did not return an id token.');
  const { data, error } = await supabase().auth.signInWithIdToken({ provider: 'google', token: idToken });
  if (error || !data.session) throw new Error(error?.message ?? 'Google sign-in did not create a session.');
  return completeSupabaseSignIn(data.session.access_token);
}

export async function signInWithEmail(email: string, password: string): Promise<SignInOutcome> {
  const { data, error } = await supabase().auth.signInWithPassword({ email, password });
  if (error) {
    const message = emailAuthMessage(error);
    if (error.code === 'email_not_confirmed') throw new EmailNotConfirmedError(message);
    if (error.code === 'invalid_credentials') throw new InvalidCredentialsError(message);
    throw new Error(message);
  }
  if (!data.session) throw new Error('Email sign-in could not be completed.');
  return completeSupabaseSignIn(data.session.access_token);
}

/** Returns false when Supabase confirmation-email is enabled. In that case
 * the caller must ask the person to confirm their address before logging in.
 * An address that already has an account also returns false, with no email
 * sent — Supabase does not reveal which addresses are registered. */
export async function signUpWithEmail(email: string, password: string, name?: string): Promise<boolean> {
  const fullName = name?.trim().replace(/\s+/g, ' ');
  const { data, error } = await supabase().auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: EMAIL_CONFIRM_REDIRECT,
      // Kept by Supabase as `user_metadata.full_name`, so the name survives
      // the confirm-your-email round trip and the backend reads it from the
      // session on the first sign-in, however that sign-in happens.
      ...(fullName ? { data: { full_name: fullName } } : {}),
    },
  });
  if (error) throw new Error(emailAuthMessage(error));
  if (!data.session) return false;
  await completeSupabaseSignIn(data.session.access_token, fullName);
  return true;
}

export async function resendConfirmationEmail(email: string): Promise<void> {
  const { error } = await supabase().auth.resend({
    type: 'signup',
    email,
    options: { emailRedirectTo: EMAIL_CONFIRM_REDIRECT },
  });
  if (error) throw new Error(emailAuthMessage(error));
}

/** Sends the reset link. Succeeds for an unknown address too, for the same
 *  reason sign-up does. */
export async function sendPasswordReset(email: string): Promise<void> {
  const { error } = await supabase().auth.resetPasswordForEmail(email, {
    redirectTo: PASSWORD_RESET_REDIRECT,
  });
  if (error) throw new Error(emailAuthMessage(error));
}

/** The 6-digit code from a confirmation or reset email — the same step the
 *  email's link performs, for someone reading their email somewhere the link
 *  cannot reach the app. A confirmed sign-up is signed straight in; a reset
 *  code leaves a Supabase session for `setNewPassword` to finish. */
export async function verifyEmailCode(
  email: string,
  code: string,
  purpose: 'signup' | 'recovery'
): Promise<AuthLinkOutcome> {
  const { data, error } = await supabase().auth.verifyOtp({
    email,
    token: code.replace(/\s+/g, ''),
    type: purpose,
  });
  if (error || !data.session) {
    throw new Error(
      error?.code === 'otp_expired'
        ? 'That code has expired. Send a new one.'
        : "That code didn't work. Check it, or send a new one."
    );
  }
  if (purpose === 'recovery') return 'passwordReset';
  await completeSupabaseSignIn(data.session.access_token);
  return 'signedIn';
}

/** The last step of a reset: `finishSupabaseCallback` has already turned the
 *  link into a Supabase session, so this sets the password on it and signs
 *  in to PhotoPilot with it. */
export async function setNewPassword(password: string): Promise<SignInOutcome> {
  const client = supabase();
  const { error } = await client.auth.updateUser({ password });
  if (error) throw new Error(emailAuthMessage(error));
  const { data } = await client.auth.getSession();
  if (!data.session) {
    throw new Error('That reset link has expired. Request a new one in the app.');
  }
  return completeSupabaseSignIn(data.session.access_token);
}

/** Ends the Supabase session and the Google SDK's own, locally. Google's
 *  matters for the next sign-in: without it the SDK silently reuses the
 *  account it last returned, and there is no way to pick a different one. */
async function signOutOfProviders(): Promise<void> {
  try {
    await supabase().auth.signOut({ scope: 'local' });
  } catch {
    // Already gone, or Supabase is not configured in this build.
  }
  const webClientId = googleWebClientId();
  if (!webClientId) return;
  try {
    // Configured here too, not only on sign-in: after a restart the SDK still
    // remembers the account, but nothing in this process has configured it.
    const { GoogleSignin } = await import('@react-native-google-signin/google-signin');
    configureGoogle(GoogleSignin, webClientId);
    await GoogleSignin.signOut();
  } catch {
    // Best-effort: the PhotoPilot session is what actually ended.
  }
}

/** Decision #6: sign-out never touches the server-side balance (it stays on
 *  `userId`) — it only stops this device from acting as that account. */
export async function signOut(): Promise<void> {
  if (!session) return;
  await session.signOut();
  invalidateMe();
  await signOutOfProviders();
  useAccountStore.getState().setUserId(null);
  await forgetProfile();
  try {
    const Purchases = (await import('react-native-purchases')).default;
    // Re-key RevenueCat back to this device's own anonymous identity rather
    // than RevenueCat's own generated anonymous id, so a future sign-in from
    // this same device is re-keying the identity it started with (decision
    // #1: `appUserID` stays `device_id` for an anonymous caller).
    const me = await fetchMe();
    if (me) await Purchases.logIn(me.device_id);
  } catch {
    // Best-effort — the next purchase-time `initialize()` reconfigures
    // RevenueCat against whatever `GET /v1/me` returns anyway.
  }
  // The pill still shows the account's balance until something re-reads
  // it; the device's own (usually zero, after migration) is what is true now.
  await refreshEntitlement().catch(() => undefined);
}

/** After account deletion: everything `signOut` ends on this device, except
 *  the PhotoPilot session, which `commerce/account.ts` wipes itself. The
 *  server has already erased the account, so there is nothing to re-key
 *  RevenueCat to — it goes back to an anonymous id until the next attest. */
export async function forgetDeletedAccount(): Promise<void> {
  invalidateMe();
  await signOutOfProviders();
  useAccountStore.getState().setUserId(null);
  await forgetProfile();
  try {
    const Purchases = (await import('react-native-purchases')).default;
    await Purchases.logOut();
  } catch {
    // Already anonymous, or RevenueCat is not configured in this build.
  }
}

/** Whether this account has a password to change — an email sign-up, as
 *  opposed to Apple or Google. Read from the Supabase session itself, which
 *  is the one place that knows; false when there is none on this phone. */
export async function accountHasPassword(): Promise<boolean> {
  try {
    const { data } = await supabase().auth.getSession();
    const user = data.session?.user;
    if (!user) return false;
    const providers = (user.app_metadata?.providers as string[] | undefined) ?? [user.app_metadata?.provider];
    return providers.includes('email');
  } catch {
    return false;
  }
}
