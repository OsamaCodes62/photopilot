// mobile/src/ai/__tests__/upload.test.ts
import { AssetUploader } from '../upload';
import { SessionManager, TokenStorage } from '../session';

class InMemoryStorage implements TokenStorage {
  private data = new Map<string, string>();
  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, val: string) { this.data.set(key, val); }
  async removeItem(key: string) { this.data.delete(key); }
}

describe('AssetUploader', () => {
  let session: SessionManager;
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    const storage = new InMemoryStorage();
    await storage.setItem('photopilot_access_token', 'mock_token');
    session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('orchestrates asset upload through presigned PUT and commit', async () => {
    const progressUpdates: number[] = [];

    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);

      // Local file resolution
      if (urlStr === 'file:///local/photo.jpg') {
        return {
          ok: true,
          blob: async () => ({
            size: 2048,
            type: 'image/jpeg',
          }),
        };
      }

      // 1. POST /v1/assets
      if (urlStr.includes('/v1/assets') && init?.method === 'POST' && !urlStr.includes('/commit')) {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            asset_id: 'asset_789',
            upload_url: 'https://storage.photopilot.app/upload/asset_789.jpg',
            expires_in: 300,
          }),
        };
      }

      // 2. Direct PUT to upload_url
      if (urlStr.includes('storage.photopilot.app') && init?.method === 'PUT') {
        return {
          ok: true,
          status: 200,
        };
      }

      // 3. POST /v1/assets/:id/commit
      if (urlStr.includes('/v1/assets/asset_789/commit')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            asset_id: 'asset_789',
            width: 1920,
            height: 1080,
            mime_type: 'image/jpeg',
          }),
        };
      }

      return { ok: false, status: 404 };
    });

    globalThis.fetch = fetchMock as any;

    const uploader = new AssetUploader(session, 'https://api.photopilot.app');
    const result = await uploader.upload({
      uri: 'file:///local/photo.jpg',
      onProgress: (p) => progressUpdates.push(p),
    });

    expect(result.assetId).toBe('asset_789');
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.mimeType).toBe('image/jpeg');
    expect(progressUpdates).toContain(1);
  });

  it('rejects with cancelled error if abort signal is already triggered', async () => {
    const controller = new AbortController();
    controller.abort();

    const uploader = new AssetUploader(session, 'https://api.photopilot.app');
    await expect(
      uploader.upload({
        uri: 'file:///local/photo.jpg',
        signal: controller.signal,
      })
    ).rejects.toMatchObject({
      kind: 'cancelled',
      message: 'Upload cancelled.',
    });
  });
});
