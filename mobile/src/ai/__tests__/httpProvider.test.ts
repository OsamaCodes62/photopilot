// mobile/src/ai/__tests__/httpProvider.test.ts
import { HttpAiEditService } from '../httpProvider';
import { SessionManager, TokenStorage } from '../session';
import { ResultImageCache } from '../cache';
import type { EditRequest } from '../types';
import { USER_FACING_MESSAGES } from '../errors';
import { AssetUploader } from '../upload';

class MockStorage implements TokenStorage {
  private data = new Map<string, string>();
  async getItem(key: string) { return this.data.get(key) ?? null; }
  async setItem(key: string, val: string) { this.data.set(key, val); }
  async removeItem(key: string) { this.data.delete(key); }
}

function makeRequest(overrides: Partial<EditRequest> = {}): EditRequest {
  return {
    projectId: 'proj_1',
    sourceVersionId: 'v_orig',
    imageUri: 'file:///local/photo.jpg',
    prompt: 'Make it golden hour',
    quality: 'standard',
    mask: null,
    idempotencyKey: 'idem_key_1',
    // Already registered server-side by default, so existing tests exercise
    // the direct-submit path; the lazy-registration path (null remote ids)
    // has its own dedicated tests below.
    projectRemoteId: 'proj_1',
    sourceVersionRemoteId: 'v_orig',
    referenceImageUris: [],
  sourceMimeType: 'image/jpeg',
    sourceWidth: 800,
    sourceHeight: 600,
    ...overrides,
  };
}

describe('HttpAiEditService', () => {
  let session: SessionManager;
  let mockCache: ResultImageCache;
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    const storage = new MockStorage();
    await storage.setItem('photopilot_access_token', 'valid_token');
    session = new SessionManager({
      baseUrl: 'https://api.photopilot.app',
      storage,
    });
    mockCache = {
      isCached: jest.fn().mockReturnValue(false),
      getCachedUri: jest.fn().mockReturnValue(null),
      fetchAndCache: jest.fn().mockResolvedValue({
        localImageUri: 'file:///cached/v_result.jpg',
        localThumbUri: 'file:///cached/v_result.thumb.jpg',
        bytes: 4096,
      }),
    } as any;
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it('submits edit request with Idempotency-Key header and parses response', async () => {
    let sentIdempotencyKey: string | null = null;
    let sentBody: Record<string, unknown> | null = null;
    globalThis.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as any;
      sentIdempotencyKey = headers?.get?.('Idempotency-Key') ?? headers?.['Idempotency-Key'] ?? null;
      sentBody = JSON.parse(String(init?.body));
      return {
        ok: true,
        status: 202,
        json: async () => ({
          edit_id: 'edit_abc_123',
          status: 'running',
          poll_after_ms: 800,
        }),
      };
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    const abort = new AbortController();
    const job = await service.submit(makeRequest({ quality: 'high' }), abort.signal);

    expect(job.editId).toBe('edit_abc_123');
    expect(job.status).toBe('running');
    expect(job.stage).toBe(0);
    expect(job.pollAfterMs).toBe(800);
    expect(sentIdempotencyKey).toBe('idem_key_1');
    expect(sentBody).toMatchObject({ quality: 'high' });
  });

  describe('reference_role', () => {
    // The server's request schema forbids unknown fields, so the role is only
    // sent when it says something: an older backend must keep accepting every
    // ordinary edit.
    async function submitAndCaptureBody(overrides: Partial<EditRequest>) {
      jest.spyOn(AssetUploader.prototype, 'upload').mockResolvedValue({
        assetId: 'asset_ref',
        width: 900,
        height: 1200,
        mimeType: 'image/jpeg',
      });
      let sentBody: Record<string, unknown> | null = null;
      globalThis.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body));
        return {
          ok: true,
          status: 202,
          json: async () => ({ edit_id: 'edit_1', status: 'queued', poll_after_ms: 800 }),
        };
      }) as any;
      const service = new HttpAiEditService({ baseUrl: 'https://api.photopilot.app', session, cache: mockCache });
      await service.submit(makeRequest(overrides), new AbortController().signal);
      return sentBody as unknown as Record<string, unknown>;
    }

    it('sends reference_role for a scene with a reference', async () => {
      const body = await submitAndCaptureBody({
        referenceImageUris: ['file:///local/scene.jpg'],
        referenceRole: 'scene',
      });
      expect(body).toMatchObject({ reference_asset_ids: ['asset_ref'], reference_role: 'scene' });
    });

    it('sends reference_role for a couple with both of its pictures, and omits it with only one', async () => {
      const couple = await submitAndCaptureBody({
        referenceImageUris: ['file:///local/couple-reference.jpg', 'file:///local/partner.jpg'],
        referenceRole: 'couple',
      });
      expect(couple).toMatchObject({ reference_asset_ids: ['asset_ref', 'asset_ref'], reference_role: 'couple' });
      const lone = await submitAndCaptureBody({ referenceImageUris: ['file:///local/partner.jpg'], referenceRole: 'couple' });
      expect(lone).not.toHaveProperty('reference_role');
    });

    it('omits it for a style edit, and for a scene with nothing to be the scene', async () => {
      const style = await submitAndCaptureBody({ referenceImageUris: ['file:///local/ref.jpg'], referenceRole: 'style' });
      expect(style).not.toHaveProperty('reference_role');
      const noRef = await submitAndCaptureBody({ referenceImageUris: [], referenceRole: 'scene' });
      expect(noRef).not.toHaveProperty('reference_role');
    });
  });

  it('registers the project when sourceVersionRemoteId is null, then submits against the resolved server version id', async () => {
    const calledUrls: string[] = [];
    globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const urlStr = String(url);
      calledUrls.push(`${init?.method ?? 'GET'} ${urlStr}`);

      if (urlStr === 'file:///local/photo.jpg') {
        return { ok: true, blob: async () => ({ size: 2048, type: 'image/jpeg' }) };
      }
      if (urlStr.endsWith('/v1/assets') && init?.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            asset_id: 'asset_new',
            upload_url: 'https://storage.photopilot.app/upload/asset_new.jpg',
            expires_in: 300,
          }),
        };
      }
      if (urlStr.includes('storage.photopilot.app') && init?.method === 'PUT') {
        return { ok: true, status: 200 };
      }
      if (urlStr.includes('/v1/assets/asset_new/commit')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ asset_id: 'asset_new', width: 800, height: 600, mime_type: 'image/jpeg' }),
        };
      }
      if (urlStr.endsWith('/v1/projects') && init?.method === 'POST') {
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 'proj_server_1',
            versions: [{ id: 'v_server_orig', width: 800, height: 600, byte_size: 2048, url: 'https://x/y.jpg' }],
          }),
        };
      }
      if (urlStr.includes('/v1/projects/proj_server_1/edits') && init?.method === 'POST') {
        return {
          ok: true,
          status: 202,
          json: async () => ({ edit_id: 'edit_new_1', status: 'running', poll_after_ms: 800 }),
        };
      }
      return { ok: false, status: 404 };
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    const abort = new AbortController();
    const job = await service.submit(
      makeRequest({ projectRemoteId: null, sourceVersionRemoteId: null }),
      abort.signal
    );

    expect(job.editId).toBe('edit_new_1');
    expect(job.resolvedProjectRemoteId).toBe('proj_server_1');
    expect(job.resolvedSourceVersionRemoteId).toBe('v_server_orig');
    expect(calledUrls.some((u) => u.includes('/v1/projects/proj_server_1/edits'))).toBe(true);
  });

  it('polls status and reports stage progression', async () => {
    globalThis.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        edit_id: 'edit_abc_123',
        status: 'running',
        stage: 1,
        poll_after_ms: 1000,
        credits_remaining: 7,
      }),
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    const abort = new AbortController();
    const polled = await service.poll('edit_abc_123', abort.signal);

    expect(polled.status).toBe('running');
    expect(polled.stage).toBe(1);
    expect(polled.pollAfterMs).toBe(1000);
  });

  it('throws mapped AiServiceError when poll reports failure', async () => {
    globalThis.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        edit_id: 'edit_abc_123',
        status: 'failed',
        error: {
          category: 'content_blocked',
          message: 'safety violation',
          request_id: 'req_safety',
          retryable: false,
          credit: 'refunded',
        },
        credits_remaining: 8,
      }),
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    const abort = new AbortController();
    await expect(service.poll('edit_abc_123', abort.signal)).rejects.toMatchObject({
      kind: 'rejected',
      message: USER_FACING_MESSAGES.content_blocked,
      retryable: false,
    });
  });

  it('enforces 120s timeout ceiling on polling', async () => {
    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
      timeoutCeilingMs: 50, // fast timeout for test
    });

    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({
        edit_id: 'edit_slow',
        status: 'running',
        poll_after_ms: 800,
      }),
    }) as any;

    const abort = new AbortController();
    await service.submit(makeRequest({ idempotencyKey: 'edit_slow' }), abort.signal);

    // Wait for timeout ceiling to exceed
    await new Promise((resolve) => setTimeout(resolve, 60));

    await expect(service.poll('edit_slow', abort.signal)).rejects.toMatchObject({
      kind: 'timeout',
      message: 'This is taking too long. Please try again.',
      retryable: true,
    });
  });

  it('downloads and returns cached outcome on result()', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        edit_id: 'edit_done',
        status: 'succeeded',
        stage: 2,
        version: {
          id: 'v_final_1',
          url: 'https://storage.photopilot.app/v_final_1.jpg',
          thumb_url: 'https://storage.photopilot.app/v_final_1.thumb.jpg',
          width: 1024,
          height: 1024,
          byte_size: 4096,
        },
        credits_remaining: 7,
      }),
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    const abort = new AbortController();
    const outcome = await service.result('edit_done', abort.signal);

    expect(outcome.versionId).toBe('v_final_1');
    expect(outcome.versionRemoteId).toBe('v_final_1');
    expect(outcome.imageUrl).toBe('file:///cached/v_result.jpg');
    expect(outcome.creditsRemaining).toBe(7);
    expect(mockCache.fetchAndCache).toHaveBeenCalledWith(
      expect.objectContaining({
        versionId: 'v_final_1',
        imageUrl: 'https://storage.photopilot.app/v_final_1.jpg',
      })
    );
  });

  it('dispatches cancel request on cancel()', async () => {
    let cancelCalled = false;
    globalThis.fetch = jest.fn(async (url: string) => {
      if (String(url).includes('/v1/edits/edit_to_cancel/cancel')) {
        cancelCalled = true;
        return { ok: true, status: 204 };
      }
      return { ok: false, status: 404 };
    }) as any;

    const service = new HttpAiEditService({
      baseUrl: 'https://api.photopilot.app',
      session,
      cache: mockCache,
    });

    await service.cancel('edit_to_cancel');
    expect(cancelCalled).toBe(true);
  });
});
