// What SessionManager puts in `POST /v1/auth/attest`: the real Play Integrity
// token on Android, the old placeholder only where none can be had.
import { Platform } from 'react-native';
import { SessionManager, TokenStorage } from '../session';

const mockPlayToken = jest.fn();
jest.mock('../playIntegrity', () => ({
  requestPlayIntegrityToken: (...args: unknown[]) => mockPlayToken(...args),
}));

class MemoryStorage implements TokenStorage {
  private store = new Map<string, string>();
  async getItem(key: string) {
    return this.store.get(key) ?? null;
  }
  async setItem(key: string, value: string) {
    this.store.set(key, value);
  }
  async removeItem(key: string) {
    this.store.delete(key);
  }
}

function attestFetch() {
  return jest
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({}) })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ challenge_id: 'ch_1', nonce: 'nonce_from_server', expires_in: 120 }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ token: 'jwt', expires_in: 900, device_id: 'dev_1' }),
    });
}

function attestBody(fetchMock: jest.Mock) {
  const call = fetchMock.mock.calls.find((c) => String(c[0]).endsWith('/v1/auth/attest'));
  return JSON.parse(call![1].body);
}

describe('attestation payload', () => {
  const realFetch = globalThis.fetch;
  let os: jest.ReplaceProperty<typeof Platform.OS>;

  afterEach(() => {
    globalThis.fetch = realFetch;
    os.restore();
    mockPlayToken.mockReset();
  });

  it('sends the Play Integrity token, requested with the challenge nonce, on Android', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'android');
    mockPlayToken.mockResolvedValue('real.play.integrity.token.here');
    const fetchMock = attestFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SessionManager({ baseUrl: 'https://api.test', storage: new MemoryStorage() }).getValidToken();

    expect(mockPlayToken).toHaveBeenCalledWith('nonce_from_server');
    const body = attestBody(fetchMock);
    expect(body.platform).toBe('android');
    expect(body.attestation).toBe('real.play.integrity.token.here');
    expect(body.challenge_id).toBe('ch_1');
  });

  it('falls back to the placeholder when no token can be had', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'android');
    mockPlayToken.mockResolvedValue(null);
    const fetchMock = attestFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SessionManager({ baseUrl: 'https://api.test', storage: new MemoryStorage() }).getValidToken();

    expect(attestBody(fetchMock).attestation).toBe('device_attestation_token');
  });

  it('does not ask Play on iOS', async () => {
    os = jest.replaceProperty(Platform, 'OS', 'ios');
    const fetchMock = attestFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await new SessionManager({ baseUrl: 'https://api.test', storage: new MemoryStorage() }).getValidToken();

    expect(mockPlayToken).not.toHaveBeenCalled();
    expect(attestBody(fetchMock).platform).toBe('ios');
  });
});
