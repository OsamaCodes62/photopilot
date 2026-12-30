// mobile/src/ai/session.ts
//
// Device attestation, session tokens, secure storage, and 401 transparent refresh.
// See plan/06-milestone-2-backend.md §7.2, §10.2.
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseApiError } from './errors';
import { requestPlayIntegrityToken } from './playIntegrity';

export interface TokenStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const TOKEN_KEY = 'photopilot_access_token';
const REFRESH_TOKEN_KEY = 'photopilot_refresh_token';
const DEVICE_ID_KEY = 'photopilot_device_id';
const EXPIRES_AT_KEY = 'photopilot_expires_at';
/** Set only while signed in (accounts spec decision #1). Its presence, not a
 *  separate boolean, is what `isSignedIn()` and `getValidToken()` branch on —
 *  one fewer piece of state that could disagree with the token itself. */
const USER_ID_KEY = 'photopilot_user_id';
/** The `key_id` this install attests with. Minted once and then sent on EVERY
 *  attest, because it is what the server matches a device on
 *  (`Device.attestation_key_id`) — not the server-issued device id. This
 *  used to send `deviceId` instead, which is a different value from the key
 *  the device was created with, so every re-attest (every token expiry)
 *  missed the existing row, minted a new device with a fresh signup grant,
 *  and stranded the previous balance on the old one. */
const ATTEST_KEY_ID_KEY = 'photopilot_attest_key_id';

/** Every key this module persists. Exported so an account wipe (07 §5.3 step
 *  6, "every SecureStore key") can be complete by construction rather than by
 *  a caller remembering all five — a token left behind after a deletion is a
 *  credential for an account that no longer exists. */
export const SESSION_STORAGE_KEYS = [
  TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  DEVICE_ID_KEY,
  EXPIRES_AT_KEY,
  USER_ID_KEY,
  ATTEST_KEY_ID_KEY,
] as const;

export class DefaultSecureStorage implements TokenStorage {
  private secureStore: any = null;

  constructor() {
    try {
      // Dynamic require so missing native module / web doesn't crash on import
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      this.secureStore = require('expo-secure-store');
    } catch {
      this.secureStore = null;
    }
  }

  async getItem(key: string): Promise<string | null> {
    if (this.secureStore?.getItemAsync) {
      try {
        return await this.secureStore.getItemAsync(key);
      } catch {
        // Fall back to AsyncStorage if SecureStore fails
      }
    }
    return AsyncStorage.getItem(key);
  }

  async setItem(key: string, value: string): Promise<void> {
    if (this.secureStore?.setItemAsync) {
      try {
        await this.secureStore.setItemAsync(key, value);
        return;
      } catch {
        // Fall back to AsyncStorage
      }
    }
    await AsyncStorage.setItem(key, value);
  }

  /** Removes the key from BOTH stores. `setItem` lands in AsyncStorage
   *  whenever SecureStore refuses the write (a keychain error, a build
   *  without the native module), and deleting a key SecureStore never held
   *  succeeds — so returning after that delete used to leave the fallback
   *  copy behind: a signed-out app came back signed in on its next launch,
   *  and an erased account's token outlived the account. */
  async removeItem(key: string): Promise<void> {
    if (this.secureStore?.deleteItemAsync) {
      try {
        await this.secureStore.deleteItemAsync(key);
      } catch {
        // Nothing SecureStore can remove; the AsyncStorage copy still goes.
      }
    }
    await AsyncStorage.removeItem(key);
  }
}

export interface SessionConfig {
  baseUrl: string;
  storage?: TokenStorage;
  devBypass?: boolean;
}

export interface SessionState {
  token: string | null;
  refreshToken: string | null;
  deviceId: string | null;
  expiresAt: number | null;
  /** The signed-in account's id, or `null` while anonymous. Accounts spec
   *  decision #1: `deviceId` above stays a device/security signal only and
   *  is always populated (embedded in a user token's `device_id` claim once
   *  signed in — see `security/tokens.Principal` on the backend); `userId`
   *  is what tells the rest of the app whether it is looking at an
   *  anonymous or a real session. */
  userId: string | null;
}

/** What a successful sign-in hands to `SessionManager.completeSignIn`. Same
 *  shape as the backend's `SignInView` (app/schemas.py), minus the fields
 *  the caller (`commerce/signIn.ts`) already consumed before this point. */
export interface UserSession {
  token: string;
  expiresIn: number;
  userId: string;
  deviceId: string;
}

/** How a signed-in session outlives its fifteen-minute PhotoPilot token.
 *  Supplied by `commerce/signIn.ts`, which owns Supabase — this module only
 *  knows the backend. */
export interface UserSessionRenewal {
  /** A current Supabase access token (refreshed if it had expired), or
   *  `null` when the Supabase session is gone for good — signed out
   *  elsewhere, refresh token revoked, or never configured. Throws for a
   *  transient failure (offline), which must NOT end the session. */
  supabaseAccessToken(): Promise<string | null>;
  /** The user session ended without the person signing out — renewal was
   *  refused. Called after the device is anonymous again, so the account UI
   *  and RevenueCat can follow. */
  onEnded(deviceId: string): void;
}

interface DeviceSession {
  token: string;
  refreshToken: string | null;
  deviceId: string;
  expiresIn: number;
}

export class SessionManager {
  private baseUrl: string;
  private storage: TokenStorage;
  private devBypass: boolean;
  private state: SessionState = {
    token: null,
    refreshToken: null,
    deviceId: null,
    expiresAt: null,
    userId: null,
  };
  private refreshPromise: Promise<string> | null = null;
  private renewal: UserSessionRenewal | null = null;

  constructor(config: SessionConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.storage = config.storage ?? new DefaultSecureStorage();
    this.devBypass = config.devBypass ?? (__DEV__ || process.env.EXPO_PUBLIC_AUTH_BYPASS === 'true');
  }

  setUserSessionRenewal(renewal: UserSessionRenewal | null): void {
    this.renewal = renewal;
  }

  setStorage(storage: TokenStorage): void {
    this.storage = storage;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/+$/, '');
  }

  async getValidToken(): Promise<string> {
    if (this.state.token && (!this.state.expiresAt || Date.now() < this.state.expiresAt - 30_000)) {
      return this.state.token;
    }

    // Try reading from storage. The app's real callers all share exactly one
    // `SessionManager` instance (`ai/sessionInstance.ts` — see its module
    // comment for why a per-module instance was a correctness bug, not just
    // duplication), so this read-through mostly matters for a cold start or
    // a test constructing its own instance directly. Storage is shared
    // process-wide regardless, which is what makes a sign-in completed
    // through one instance visible to any other instance's very next call —
    // the mechanism behind decision #10's "the client's auth context fully
    // switches" whenever more than one instance does exist.
    if (!this.state.token) {
      // One keychain round trip's worth of latency instead of four: the
      // reads are independent, and this runs before the first request of
      // every cold start.
      const [storedToken, storedDeviceId, storedUserId, storedExpiresAt] = await Promise.all([
        this.storage.getItem(TOKEN_KEY),
        this.storage.getItem(DEVICE_ID_KEY),
        this.storage.getItem(USER_ID_KEY),
        this.storage.getItem(EXPIRES_AT_KEY),
      ]);
      if (storedToken) {
        this.state.token = storedToken;
        this.state.deviceId = storedDeviceId;
        this.state.userId = storedUserId;
        this.state.expiresAt = storedExpiresAt ? parseInt(storedExpiresAt, 10) : Date.now() + 900_000;
        // A token hydrated from storage still has to pass the same freshness
        // check the in-memory fast path above already applies — a cold start
        // that reads back a token which expired while the app was closed
        // must not hand it out as if it were still valid, most importantly
        // for a signed-in session: `performAuth` below is what notices the
        // expiry and drops `photopilot_user_id` rather than this call
        // silently returning a stale user token no request can actually use.
        if (Date.now() < this.state.expiresAt - 30_000) {
          return storedToken;
        }
      }
    }

    return this.refreshToken();
  }

  /** The signed-in account's id, or `null` while anonymous. Reads through to
   *  storage the same way `getValidToken` does, so it reflects a sign-in
   *  completed via a *different* `SessionManager` instance. */
  async getUserId(): Promise<string | null> {
    if (this.state.userId) return this.state.userId;
    return this.storage.getItem(USER_ID_KEY);
  }

  async isSignedIn(): Promise<boolean> {
    return (await this.getUserId()) !== null;
  }

  /** Adopt a freshly issued user session (accounts spec decisions #1/#3/#4):
   *  `commerce/signIn.ts` calls this right after the backend confirms sign-in
   *  and right before `Purchases.logIn(userId)`. From this point every
   *  `authenticatedFetch` on *any* `SessionManager` instance sends this token
   *  — see the storage note in `getValidToken` — which is what decision #10
   *  means by "fully switch," not just RevenueCat's identity. */
  async completeSignIn(next: UserSession): Promise<void> {
    this.state.token = next.token;
    this.state.deviceId = next.deviceId;
    this.state.userId = next.userId;
    this.state.expiresAt = Date.now() + next.expiresIn * 1000;
    this.state.refreshToken = null;

    await this.storage.setItem(TOKEN_KEY, next.token);
    await this.storage.setItem(DEVICE_ID_KEY, next.deviceId);
    await this.storage.setItem(USER_ID_KEY, next.userId);
    await this.storage.setItem(EXPIRES_AT_KEY, String(this.state.expiresAt));
  }

  /** Accounts spec decision #6: sign-out never deletes the account's
   *  server-side balance — that stays on `userId`, untouched by anything this
   *  method does — it only stops this device from acting as that account.
   *  The device id is kept (same reasoning as `clearSession` below): the very
   *  next authenticated call re-attests AS THIS DEVICE and operates
   *  anonymously from then on, exactly like a fresh install that has not
   *  signed in yet, until `completeSignIn` runs again. */
  async signOut(): Promise<void> {
    // Storage first, memory second — see `forget`.
    await this.forget([TOKEN_KEY, USER_ID_KEY, EXPIRES_AT_KEY, REFRESH_TOKEN_KEY], () => {
      this.state.token = null;
      this.state.userId = null;
      this.state.expiresAt = null;
      this.state.refreshToken = null;
    });
  }

  /** Removes `keys` from storage, THEN clears memory with `clearMemory`.
   *
   *  The other order is a race: with memory already empty, any request made
   *  while the removals are still in flight (a keychain round trip each)
   *  falls through to `getValidToken`'s storage read, finds the credential
   *  that is about to be removed, and puts it back in memory — where it
   *  outlives the removal. After a sign-out that meant a "signed-out" app
   *  still acting as the account (its balance, its Pro) until the token
   *  expired. In this order a request in that window still sees the old
   *  in-memory credential — the operation has not finished — and every
   *  request after it finds both memory and storage empty. */
  private async forget(keys: readonly string[], clearMemory: () => void): Promise<void> {
    await Promise.all(keys.map((key) => this.storage.removeItem(key)));
    clearMemory();
  }

  async refreshToken(): Promise<string> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.performAuth()
      .then((token) => {
        this.refreshPromise = null;
        return token;
      })
      .catch((err) => {
        this.refreshPromise = null;
        throw err;
      });

    return this.refreshPromise;
  }

  private async performAuth(): Promise<string> {
    // Before concluding THIS instance's session has expired, re-hydrate
    // straight from storage rather than trusting in-memory state. Storage is
    // shared process-wide, so it may hold a token another `SessionManager`
    // instance (or this same instance, moments ago) wrote and that is still
    // perfectly valid — e.g. a 401 caused by a *different*, separately-
    // cached instance sending a stale anonymous token (see
    // ai/sessionInstance.ts's module comment) reaches this same method via
    // `authenticatedFetch`'s retry path. Blindly wiping `photopilot_user_id`
    // here, just because a token needed refreshing, used to delete an
    // otherwise-valid, just-completed sign-in for the entire app. Only when
    // storage's own freshest token is itself missing or expired do we treat
    // the session as genuinely over.
    const freshToken = await this.storage.getItem(TOKEN_KEY);
    const freshExpiresAtRaw = await this.storage.getItem(EXPIRES_AT_KEY);
    const freshExpiresAt = freshExpiresAtRaw ? parseInt(freshExpiresAtRaw, 10) : null;
    if (freshToken && (!freshExpiresAt || Date.now() < freshExpiresAt - 30_000)) {
      this.state.token = freshToken;
      this.state.deviceId = await this.storage.getItem(DEVICE_ID_KEY);
      this.state.userId = await this.storage.getItem(USER_ID_KEY);
      this.state.expiresAt = freshExpiresAt ?? Date.now() + 900_000;
      return freshToken;
    }

    const userId = await this.getUserId();
    if (userId === null) {
      const device = await this.fetchDeviceSession();
      await this.saveSession(device);
      return device.token;
    }

    // A signed-in user's token has expired. The account is kept by
    // re-exchanging the Supabase session, which outlives it: attest as this
    // device, then trade the refreshed Supabase token for a new user token
    // (`POST /v1/auth/supabase` accepts a device bearer, and for a returning
    // user it migrates nothing and grants no second bonus).
    //
    // The device token is NOT saved until renewal is known to have been
    // refused. Saved alongside the still-present user id, it would read as
    // a valid signed-in session while sending anonymous requests — spending
    // the device's (post-migration, empty) balance instead of the account's.
    // A transient failure anywhere here throws and leaves the session as it
    // was, so the next request tries again.
    const device = await this.fetchDeviceSession();
    const renewed = this.renewal ? await this.renewUserSession(device.token) : null;
    if (renewed) return renewed;

    // Renewal refused (or impossible): end the user session honestly, as an
    // implicit sign-out (decision #6) — anonymous as this same device.
    await this.storage.removeItem(USER_ID_KEY);
    this.state.userId = null;
    await this.saveSession(device);
    this.renewal?.onEnded(device.deviceId);
    return device.token;
  }

  /** The new user token, or `null` when the account refused renewal. */
  private async renewUserSession(deviceToken: string): Promise<string | null> {
    const accessToken = await this.renewal!.supabaseAccessToken();
    if (!accessToken) return null;

    const resp = await fetch(`${this.baseUrl}/v1/auth/supabase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${deviceToken}` },
      body: JSON.stringify({ access_token: accessToken }),
    });
    if (resp.status === 401) return null;
    if (!resp.ok) {
      const errData = await resp.json().catch(() => null);
      throw parseApiError(errData, resp.status);
    }
    const data = await resp.json();
    await this.completeSignIn({
      token: data.token,
      expiresIn: data.expires_in,
      userId: data.user_id,
      deviceId: data.device_id,
    });
    return data.token;
  }

  /** A fresh anonymous device token. Not persisted — the caller decides. */
  private async fetchDeviceSession(): Promise<DeviceSession> {
    // POST /v1/auth/session is a development shortcut the production API
    // does not have, so only a dev-bypass build asks for it. Every other
    // launch used to spend a round trip on its 404 before the real
    // challenge/attest below.
    if (this.devBypass) {
      try {
        const sessionResp = await fetch(`${this.baseUrl}/v1/auth/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            platform: Platform.OS === 'ios' ? 'ios' : 'android',
            dev_bypass: this.devBypass,
          }),
        });

        if (sessionResp.ok) {
          const data = await sessionResp.json();
          return {
            token: data.token || data.access_token,
            expiresIn: data.expires_in ?? 900,
            deviceId: data.device_id || 'dev_device',
            refreshToken: data.refresh_token || null,
          };
        }
      } catch {
        // Endpoint not found or network issue, proceed to standard challenge/attest
      }
    }

    // Standard two-step attestation:
    // 1. GET /v1/auth/challenge
    const challengeResp = await fetch(`${this.baseUrl}/v1/auth/challenge`);
    if (!challengeResp.ok) {
      const errData = await challengeResp.json().catch(() => null);
      throw parseApiError(errData, challengeResp.status);
    }
    const challenge = await challengeResp.json();

    // 2. POST /v1/auth/attest
    const platform = Platform.OS === 'ios' ? 'ios' : 'android';
    const keyId = await this.attestKeyId();
    // A real Play Integrity token bound to this challenge's nonce on Android;
    // the placeholder only where none can be had (and the server will then
    // accept it only if attestation is off, as on the testing stack).
    const playToken =
      platform === 'android' ? await requestPlayIntegrityToken(challenge.nonce) : null;
    const attestPayload = {
      platform,
      attestation: playToken ?? 'device_attestation_token',
      key_id: keyId,
      challenge_id: challenge.challenge_id,
      device: deviceInfo(),
    };

    const attestResp = await fetch(`${this.baseUrl}/v1/auth/attest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(attestPayload),
    });

    if (!attestResp.ok) {
      const errData = await attestResp.json().catch(() => null);
      throw parseApiError(errData, attestResp.status);
    }

    const attestData = await attestResp.json();
    return {
      token: attestData.token,
      refreshToken: null,
      deviceId: attestData.device_id || keyId,
      expiresIn: attestData.expires_in ?? 900,
    };
  }

  /** This install's stable attestation key id — see ATTEST_KEY_ID_KEY. */
  private async attestKeyId(): Promise<string> {
    const stored = await this.storage.getItem(ATTEST_KEY_ID_KEY);
    if (stored) return stored;
    const minted = `device_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    await this.storage.setItem(ATTEST_KEY_ID_KEY, minted);
    return minted;
  }

  private async saveSession(params: DeviceSession): Promise<void> {
    this.state.token = params.token;
    this.state.refreshToken = params.refreshToken;
    this.state.deviceId = params.deviceId;
    this.state.expiresAt = Date.now() + params.expiresIn * 1000;

    await this.storage.setItem(TOKEN_KEY, params.token);
    await this.storage.setItem(DEVICE_ID_KEY, params.deviceId);
    await this.storage.setItem(EXPIRES_AT_KEY, String(this.state.expiresAt));
    if (params.refreshToken) {
      await this.storage.setItem(REFRESH_TOKEN_KEY, params.refreshToken);
    }
  }

  async clearSession(): Promise<void> {
    await this.forget([TOKEN_KEY, REFRESH_TOKEN_KEY], () => {
      this.state.token = null;
      this.state.refreshToken = null;
      this.state.expiresAt = null;
    });
  }

  /** Everything `clearSession` clears, PLUS the device id and expiry.
   *
   *  The two are deliberately different operations. `clearSession` is the 401
   *  path: it drops the credential but keeps `photopilot_device_id`, because
   *  the very next thing it does is re-attest AS THAT DEVICE and it would
   *  otherwise mint a second identity for the same hardware on every token
   *  expiry. `wipeSession` is the account-deletion path (07 §5.3), where
   *  keeping the device id is precisely the thing that must not happen —
   *  re-attesting with it after `DELETE /v1/me` would name a row the server
   *  has already erased.
   *
   *  Storage is shared process-wide (SecureStore, or AsyncStorage on the
   *  fallback), so this clears the persisted keys for every SessionManager
   *  instance — the app's real callers all share one (ai/sessionInstance.ts),
   *  but a test or a not-yet-migrated caller could still hold its own. Any
   *  such instance's in-memory `state` is untouched and therefore stale, which
   *  is safe: the delete flow returns to Home, and the next authenticated call
   *  from any instance re-attests from scratch. */
  async wipeSession(): Promise<void> {
    await this.forget(SESSION_STORAGE_KEYS, () => {
      this.state = { token: null, refreshToken: null, deviceId: null, expiresAt: null, userId: null };
    });
  }

  async authenticatedFetch(pathOrUrl: string, init?: RequestInit): Promise<Response> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${this.baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
    const token = await this.getValidToken();

    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${token}`);

    const response = await fetch(url, {
      ...init,
      headers,
    });

    // Handle 401 transparent retry
    if (response.status === 401) {
      // Clear token & refresh once
      await this.clearSession();
      const newToken = await this.refreshToken();

      const retryHeaders = new Headers(init?.headers);
      retryHeaders.set('Authorization', `Bearer ${newToken}`);

      return fetch(url, {
        ...init,
        headers: retryHeaders,
      });
    }

    return response;
  }
}

/**
 * What the backend's operations dashboard shows for this install: simulator
 * vs real hardware, model and OS version. Labelling only — the server never
 * trusts it for anything else. Trimmed to the server's field limits.
 *
 * Loaded lazily and optionally: `expo-device` resolves its native module at
 * import time and throws when a build predates it (an older dev client), which
 * would otherwise take the whole app down at startup. Without it the app
 * attests exactly as before and the dashboard shows the device as "unknown".
 *
 * The native module is looked up first, without throwing: a require that
 * throws is caught below, but in development it still surfaces as an
 * "Uncaught Error" overlay on every attest.
 */
export function deviceInfo():
  | { is_simulator: boolean; model: string | null; os_version: string | null }
  | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { requireOptionalNativeModule } = require('expo') as typeof import('expo');
    if (!requireOptionalNativeModule('ExpoDevice')) return undefined;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Device = require('expo-device') as typeof import('expo-device');
    return {
      is_simulator: !Device.isDevice,
      model: Device.modelName ? Device.modelName.slice(0, 64) : null,
      os_version: Device.osVersion ? Device.osVersion.slice(0, 32) : null,
    };
  } catch {
    return undefined;
  }
}
