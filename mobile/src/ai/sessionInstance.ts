// mobile/src/ai/sessionInstance.ts
//
// The one `SessionManager` instance the app talks to. Every module that
// needs an authenticated backend call — commerce/purchases.ts,
// commerce/signIn.ts, commerce/ads.ts, commerce/account.ts,
// commerce/entitlement.ts, commerce/generatedContentReports.ts,
// ai/projectDeletion.ts, ai/httpProvider.ts — imports THIS instance instead
// of constructing its own `new SessionManager(...)`.
//
// This is not a style preference. `SessionManager.getValidToken()` returns
// its own in-memory `state.token` first, before ever re-reading storage (see
// session.ts). Storage is shared process-wide, so a sign-in completed
// through one `SessionManager` instance is written there immediately — but
// a SEPARATE instance that had already cached an unexpired token in memory
// (e.g. from an earlier anonymous device-attestation call) keeps returning
// that stale cached token for up to its ~15 minute TTL, regardless of what a
// sign-in on a different instance just wrote. Concretely: PaywallScreen
// warms commerce/purchases.ts's session with an anonymous device token,
// then `buyOffer()` signs in through commerce/signIn.ts's session (a
// different instance) and immediately calls back into purchases.ts, whose
// session object is none the wiser and keeps sending the old anonymous
// token — the exact violation decision #3/#9 exist to prevent, and the
// backend's own 401 in response to that stale token can, via
// `performAuth`'s stale-session cleanup, delete the just-created sign-in
// from shared storage (see session.ts's `performAuth` comment).
//
// One shared instance removes the whole class of bug: `completeSignIn` and
// every `authenticatedFetch` observe the exact same in-memory `state`, so
// there is no "other instance" left to go stale.
import { SessionManager } from './session';
import { resolveAppEnvPreset } from './appEnv';

/** Same precedence `ai/service.ts` and `commerce/generatedContentReports.ts`
 *  already used independently for their own base URL: EXPO_PUBLIC_APP_ENV's
 *  preset wins when set, otherwise the raw EXPO_PUBLIC_API_URL. Centralizing
 *  it here means every consumer of the shared session also agrees on which
 *  backend it is pointed at, not just which token it sends. */
export function resolveSharedApiUrl(): string | undefined {
  const preset = resolveAppEnvPreset(
    process.env['EXPO_PUBLIC_APP_ENV'] ?? process.env.EXPO_PUBLIC_APP_ENV,
  );
  return preset?.apiUrl ?? process.env['EXPO_PUBLIC_API_URL'] ?? process.env.EXPO_PUBLIC_API_URL;
}

const apiUrl = resolveSharedApiUrl();

/** `null` exactly when no backend is configured (local prototype mode) —
 *  every consumer already has the `if (!session) ...` guard this preserves. */
export const sharedSession: SessionManager | null = apiUrl ? new SessionManager({ baseUrl: apiUrl }) : null;

export const sharedSessionApiUrl = apiUrl;
