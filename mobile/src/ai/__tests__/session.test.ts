// mobile/src/ai/__tests__/session.test.ts
import { SessionManager, TokenStorage } from '../session';

class MockStorage implements TokenStorage {
  private store = new Map<string, string>();

  async getItem(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key);
  }
}

describe('SessionManager', () => {
  let storage: MockStorage;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    storage = new MockStorage();
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('authenticates via challenge-response and persists token', async () => {
    const fetchMock = jest.fn()
      // 1. POST /v1/auth/session -> 404
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({ detail: 'Not Found' }),
      })
      // 2. GET /v1/auth/challenge -> 200
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          challenge_id: 'ch_123',
          nonce: 'nonce_abc',
          expires_in: 120,
        }),
      })
      // 3. POST /v1/auth/attest -> 200
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          token: 'jwt_token_123',
          expires_in: 900,
          device_id: 'dev_456',
        }),
      });

    globalThis.fetch = fetchMock as any;

    const session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });

    const token = await session.getValidToken();
    expect(token).toBe('jwt_token_123');

    // Token stored in mock storage
    const stored = await storage.getItem('photopilot_access_token');
    expect(stored).toBe('jwt_token_123');

    // Calling getValidToken again does not trigger fetch (cached)
    const tokenAgain = await session.getValidToken();
    expect(tokenAgain).toBe('jwt_token_123');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('re-attests with the same key id, so an expired token keeps the same device', async () => {
    const attestBodies: { key_id: string; device?: { is_simulator: unknown; model: unknown; os_version: unknown } }[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/session')) return { ok: false, status: 404, json: async () => ({}) };
      if (u.endsWith('/v1/auth/challenge')) {
        return { ok: true, status: 200, json: async () => ({ challenge_id: 'ch', nonce: 'n', expires_in: 120 }) };
      }
      attestBodies.push(JSON.parse(String(init?.body)));
      // Expires immediately, so the next getValidToken has to re-attest.
      return { ok: true, status: 200, json: async () => ({ token: 't', expires_in: 0, device_id: 'dev_server_id' }) };
    }) as any;

    const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    await session.getValidToken();
    await session.getValidToken();

    expect(attestBodies).toHaveLength(2);
    expect(attestBodies[1].key_id).toBe(attestBodies[0].key_id);
    // Hardware is reported for the operations dashboard (simulator vs device).
    expect(typeof attestBodies[0].device?.is_simulator).toBe('boolean');
    expect(attestBodies[0].device).toHaveProperty('model');
    expect(attestBodies[0].device).toHaveProperty('os_version');
    // Never the server-issued device id — that is not what the server matches on.
    expect(attestBodies[1].key_id).not.toBe('dev_server_id');
  });

  it('supports direct /v1/auth/session endpoint', async () => {
    globalThis.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        token: 'session_token_xyz',
        expires_in: 900,
        device_id: 'dev_direct',
      }),
    }) as any;

    const session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });

    const token = await session.getValidToken();
    expect(token).toBe('session_token_xyz');
  });

  it('performs transparent refresh on 401 and retries the request', async () => {
    // Seed existing token in storage
    await storage.setItem('photopilot_access_token', 'stale_token');

    let requestCount = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);
      if (urlStr.includes('/v1/me')) {
        requestCount++;
        const auth = (init?.headers as any)?.get?.('Authorization') || (init?.headers as any)?.Authorization;
        if (auth === 'Bearer stale_token') {
          return {
            ok: false,
            status: 401,
            json: async () => ({
              error: { category: 'unauthorized', message: 'token expired' },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ credits: 8, plan: 'free' }),
        };
      }

      // Re-auth endpoints
      if (urlStr.includes('/v1/auth/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            token: 'refreshed_token_789',
            expires_in: 900,
            device_id: 'dev_456',
          }),
        };
      }

      return { ok: false, status: 500 };
    });

    globalThis.fetch = fetchMock as any;

    const session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });

    const res = await session.authenticatedFetch('/v1/me');
    expect(res.ok).toBe(true);
    const data = await res.json();
    expect(data.credits).toBe(8);
    expect(requestCount).toBe(2); // Stale attempt (401), then retry (200)

    const newToken = await session.getValidToken();
    expect(newToken).toBe('refreshed_token_789');
  });

  it('clears session on clearSession()', async () => {
    await storage.setItem('photopilot_access_token', 'token_to_clear');
    const session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });

    await session.clearSession();
    const stored = await storage.getItem('photopilot_access_token');
    expect(stored).toBeNull();
  });

  describe('accounts', () => {
    it('completeSignIn adopts the user session and a second instance sees it', async () => {
      const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
      await session.completeSignIn({
        token: 'user_token_1',
        expiresIn: 900,
        userId: 'user_1',
        deviceId: 'device_1',
      });

      expect(await session.getUserId()).toBe('user_1');
      expect(await session.isSignedIn()).toBe(true);
      expect(await session.getValidToken()).toBe('user_token_1');

      // Storage is shared process-wide — a different SessionManager instance
      // (e.g. commerce/purchases.ts's own) picks up the same signed-in
      // session without any explicit hand-off.
      const otherInstance = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
      expect(await otherInstance.getUserId()).toBe('user_1');
      expect(await otherInstance.getValidToken()).toBe('user_token_1');
    });

    it('signOut drops the user session but keeps the device id for the next anonymous attest', async () => {
      const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
      await session.completeSignIn({
        token: 'user_token_1',
        expiresIn: 900,
        userId: 'user_1',
        deviceId: 'device_1',
      });

      await session.signOut();

      expect(await session.getUserId()).toBeNull();
      expect(await session.isSignedIn()).toBe(false);
      expect(await storage.getItem('photopilot_access_token')).toBeNull();
      // The device id is deliberately NOT cleared — decision #6/#10: signing
      // out reverts to operating anonymously as this same device, not as a
      // freshly re-attested one.
      expect(await storage.getItem('photopilot_device_id')).toBe('device_1');
    });

    it('a request made while signOut is still clearing storage cannot bring the account back', async () => {
      // Storage removal is slow (a keychain round trip per key). A request
      // that starts in that window used to find memory empty, read the
      // not-yet-removed user token back out of storage, and leave the
      // "signed-out" app acting as the account for the rest of its lifetime.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const slowRemove = storage.removeItem.bind(storage);
      storage.removeItem = async (key: string) => {
        await gate;
        return slowRemove(key);
      };

      const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage, devBypass: false });
      await session.completeSignIn({ token: 'user_token_1', expiresIn: 900, userId: 'user_1', deviceId: 'device_1' });

      const signingOut = session.signOut();
      const duringSignOut = session.getValidToken();
      release();
      await Promise.all([signingOut, duringSignOut]);

      globalThis.fetch = jest.fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ challenge_id: 'ch_1', nonce: 'nonce_1', expires_in: 120 }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ token: 'device_token_1', expires_in: 900, device_id: 'device_1' }),
        }) as any;

      expect(await session.getUserId()).toBeNull();
      expect(await session.getValidToken()).toBe('device_token_1');
    });

    it('an expired user session does not silently keep sending the stale user id', async () => {
      await storage.setItem('photopilot_user_id', 'user_1');
      await storage.setItem('photopilot_access_token', 'expired_user_token');
      await storage.setItem('photopilot_device_id', 'device_1');
      await storage.setItem('photopilot_expires_at', String(Date.now() - 1000));

      const fetchMock = jest.fn()
        .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) }) // /v1/auth/session
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ challenge_id: 'ch_1', nonce: 'nonce_1', expires_in: 120 }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ token: 'device_token_new', expires_in: 900, device_id: 'device_1' }),
        });
      globalThis.fetch = fetchMock as any;

      const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
      const token = await session.getValidToken();

      expect(token).toBe('device_token_new');
      expect(await session.getUserId()).toBeNull();
      expect(await storage.getItem('photopilot_user_id')).toBeNull();
    });
  });
});

describe('SessionManager user-session renewal', () => {
  let storage: MockStorage;
  let originalFetch: typeof fetch;

  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  /** The anonymous attest every renewal starts with. */
  const attestCalls = () => [
    { ok: false, status: 404, json: async () => ({}) }, // /v1/auth/session
    ok({ challenge_id: 'ch_1', nonce: 'nonce_1', expires_in: 120 }),
    ok({ token: 'device_token_new', expires_in: 900, device_id: 'device_1' }),
  ];

  beforeEach(async () => {
    storage = new MockStorage();
    originalFetch = globalThis.fetch;
    await storage.setItem('photopilot_user_id', 'user_1');
    await storage.setItem('photopilot_access_token', 'expired_user_token');
    await storage.setItem('photopilot_device_id', 'device_1');
    await storage.setItem('photopilot_expires_at', String(Date.now() - 1000));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function mockFetch(...responses: unknown[]): jest.Mock {
    const fetchMock = jest.fn();
    for (const r of responses) fetchMock.mockResolvedValueOnce(r);
    globalThis.fetch = fetchMock as any;
    return fetchMock;
  }

  it('re-exchanges the Supabase session and stays signed in', async () => {
    const fetchMock = mockFetch(
      ...attestCalls(),
      ok({ token: 'user_token_2', expires_in: 900, user_id: 'user_1', device_id: 'device_1' })
    );
    const onEnded = jest.fn();
    const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    session.setUserSessionRenewal({ supabaseAccessToken: async () => 'sb_access', onEnded });

    expect(await session.getValidToken()).toBe('user_token_2');
    expect(await session.getUserId()).toBe('user_1');
    expect(await storage.getItem('photopilot_access_token')).toBe('user_token_2');
    expect(onEnded).not.toHaveBeenCalled();

    const [url, init] = fetchMock.mock.calls[3];
    expect(url).toBe('https://api.photopilot.app/v1/auth/supabase');
    expect(init.headers.Authorization).toBe('Bearer device_token_new');
    expect(JSON.parse(init.body)).toEqual({ access_token: 'sb_access' });
  });

  it('ends the session, as this device, when the Supabase session is gone', async () => {
    mockFetch(...attestCalls());
    const onEnded = jest.fn();
    const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    session.setUserSessionRenewal({ supabaseAccessToken: async () => null, onEnded });

    expect(await session.getValidToken()).toBe('device_token_new');
    expect(await session.getUserId()).toBeNull();
    expect(onEnded).toHaveBeenCalledWith('device_1');
  });

  it('ends the session when the backend refuses the Supabase token', async () => {
    mockFetch(...attestCalls(), { ok: false, status: 401, json: async () => ({}) });
    const onEnded = jest.fn();
    const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    session.setUserSessionRenewal({ supabaseAccessToken: async () => 'sb_access', onEnded });

    expect(await session.getValidToken()).toBe('device_token_new');
    expect(await session.getUserId()).toBeNull();
    expect(onEnded).toHaveBeenCalledWith('device_1');
  });

  it('keeps the account, and saves no anonymous token, when renewal fails offline', async () => {
    mockFetch(...attestCalls());
    const onEnded = jest.fn();
    const session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    session.setUserSessionRenewal({
      supabaseAccessToken: async () => {
        throw new Error('Network request failed');
      },
      onEnded,
    });

    await expect(session.getValidToken()).rejects.toThrow('Network request failed');
    expect(await session.getUserId()).toBe('user_1');
    // Were the device token saved beside the user id, the next request would
    // look signed in while spending the device's balance.
    expect(await storage.getItem('photopilot_access_token')).toBe('expired_user_token');
    expect(onEnded).not.toHaveBeenCalled();
  });
});

describe('deviceInfo on a build without the ExpoDevice native module', () => {
  it('returns undefined instead of throwing, so attestation still works', () => {
    jest.isolateModules(() => {
      jest.doMock('expo-device', () => {
        throw new Error("Cannot find native module 'ExpoDevice'");
      });
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { deviceInfo } = require('../session') as typeof import('../session');
      expect(deviceInfo()).toBeUndefined();
    });
    jest.dontMock('expo-device');
  });
});
