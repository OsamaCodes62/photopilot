// The upload as a whole: a template's bundled Reference image must be copied
// to a real file before it is read, and a read that stalls must fail loudly.
import { AssetUploader } from '../upload';
import { SessionManager, TokenStorage } from '../session';

const mockDownload = jest.fn();
jest.mock('expo-asset', () => {
  function Asset(this: any, descriptor: Record<string, unknown>) {
    this.localUri = null;
    this.descriptor = descriptor;
  }
  Asset.prototype.downloadAsync = async function (this: any) {
    this.localUri = await mockDownload(this.descriptor);
    return this;
  };
  Asset.fromModule = () => ({ uri: '', localUri: '', type: 'jpg' });
  return { Asset };
});
jest.mock('../../assets/templates', () => ({
  TEMPLATE_REFERENCE_ASSETS: {},
  TEMPLATE_CARD_ASSETS: {},
  TEMPLATE_EXAMPLE_ASSETS: {},
}));

class MemoryStorage implements TokenStorage {
  private data = new Map<string, string>();
  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, val: string) { this.data.set(key, val); }
  async removeItem(key: string) { this.data.delete(key); }
}

describe('AssetUploader with bundled and stalled local files', () => {
  let session: SessionManager;
  const realFetch = globalThis.fetch;
  const RealXHR = (globalThis as any).XMLHttpRequest;

  beforeEach(async () => {
    mockDownload.mockReset();
    const storage = new MemoryStorage();
    await storage.setItem('photopilot_access_token', 'mock_token');
    session = new SessionManager({ baseUrl: 'https://api.photopilot.app', storage });
    (globalThis as any).XMLHttpRequest = class {
      upload = {};
      status = 200;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      open() {}
      setRequestHeader() {}
      send() { setTimeout(() => this.onload?.(), 0); }
      abort() {}
    };
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    (globalThis as any).XMLHttpRequest = RealXHR;
    jest.useRealTimers();
  });

  it('reads a bundled Android resource from its cached copy, never from the bare resource name', async () => {
    mockDownload.mockResolvedValue('file:///cache/ExponentAsset-ref.jpg');
    const read: string[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.startsWith('file://')) {
        read.push(u);
        return { ok: true, blob: async () => ({ size: 4096, type: 'image/jpeg' }) };
      }
      if (u.endsWith('/v1/assets') && init?.method === 'POST') {
        return { ok: true, status: 201, json: async () => ({ asset_id: 'a1', upload_url: 'https://s/up', expires_in: 300 }) };
      }
      if (u.endsWith('/commit')) {
        return { ok: true, status: 200, json: async () => ({ asset_id: 'a1', width: 1024, height: 1024, mime_type: 'image/jpeg' }) };
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as unknown as typeof fetch;

    const out = await new AssetUploader(session, 'https://api.photopilot.app').upload({
      uri: 'assets_templates_post_cull',
    });

    expect(out.assetId).toBe('a1');
    expect(read).toEqual(['file:///cache/ExponentAsset-ref.jpg']);
  });

  it('fails with a retryable timeout when the local read never answers', async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn(() => new Promise(() => undefined)) as unknown as typeof fetch;
    const settled = new AssetUploader(session, 'https://api.photopilot.app')
      .upload({ uri: 'file:///local/photo.jpg' })
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(20_000);
    const error = await settled;
    expect(error.kind).toBe('timeout');
    expect(error.retryable).toBe(true);
  });
});
