// mobile/src/ai/__tests__/cache.test.ts
import { ResultImageCache } from '../cache';

const mockFileExists = jest.fn();
const mockFileCopy = jest.fn();
const mockFileDelete = jest.fn();
const mockFileCreate = jest.fn();
const mockFileWrite = jest.fn();

jest.mock('expo-file-system', () => {
  return {
    Paths: {
      document: 'file:///mock/documents',
      cache: 'file:///mock/cache',
    },
    Directory: jest.fn().mockImplementation((parent, name) => ({
      uri: `${parent?.uri || parent}/${name}`,
      exists: true,
      create: jest.fn(),
    })),
    File: jest.fn().mockImplementation((parent, name) => ({
      uri: `${parent?.uri || parent}/${name}`,
      get exists() {
        return mockFileExists(name);
      },
      copy: mockFileCopy,
      delete: mockFileDelete,
      create: mockFileCreate,
      write: mockFileWrite,
    })),
  };
});

jest.mock('../../persistence/projectFiles', () => ({
  ensureProjectDirs: jest.fn((projectId: string) => ({
    root: { uri: `file:///mock/documents/photopilot/projects/${projectId}` },
    versions: { uri: `file:///mock/documents/photopilot/projects/${projectId}/versions` },
    derived: { uri: `file:///mock/documents/photopilot/projects/${projectId}/derived` },
    exports: { uri: `file:///mock/documents/photopilot/projects/${projectId}/exports` },
  })),
  resolveProjectPath: jest.fn((projectId: string, relPath: string) =>
    `file:///mock/documents/photopilot/projects/${projectId}/${relPath}`
  ),
  writeDerivative: jest.fn((projectId: string, versionId: string, kind: string) =>
    `derived/${versionId}.${kind}.jpg`
  ),
}));

describe('ResultImageCache', () => {
  let cache: ResultImageCache;
  let originalFetch: typeof fetch;

  beforeEach(() => {
    cache = new ResultImageCache();
    originalFetch = globalThis.fetch;
    jest.clearAllMocks();
    mockFileExists.mockReturnValue(false);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('detects cached version and avoids redownloading', async () => {
    mockFileExists.mockImplementation((name: string) => name === 'v_cached.jpg');

    expect(cache.isCached('p1', 'v_cached')).toBe(true);
    expect(cache.getCachedUri('p1', 'v_cached')).toBe(
      'file:///mock/documents/photopilot/projects/p1/versions/v_cached.jpg'
    );

    const fetchMock = jest.fn();
    globalThis.fetch = fetchMock as any;

    const result = await cache.fetchAndCache({
      projectId: 'p1',
      versionId: 'v_cached',
      imageUrl: 'https://storage.photopilot.app/v_cached.jpg',
    });

    expect(result.localImageUri).toBe(
      'file:///mock/documents/photopilot/projects/p1/versions/v_cached.jpg'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('downloads image to temp and moves to destination on cache miss', async () => {
    mockFileExists.mockReturnValue(false);

    const fakeBytes = new Uint8Array([1, 2, 3, 4, 5]);
    globalThis.fetch = jest.fn(async (url: string) => {
      const urlStr = String(url);
      if (urlStr.includes('thumb')) {
        return {
          ok: true,
          arrayBuffer: async () => fakeBytes.buffer,
        };
      }
      return {
        ok: true,
        arrayBuffer: async () => fakeBytes.buffer,
      };
    }) as any;

    const result = await cache.fetchAndCache({
      projectId: 'p1',
      versionId: 'v_fresh',
      imageUrl: 'https://storage.photopilot.app/v_fresh.jpg',
      thumbUrl: 'https://storage.photopilot.app/v_fresh_thumb.jpg',
    });

    expect(result.localImageUri).toBe(
      'file:///mock/documents/photopilot/projects/p1/versions/v_fresh.jpg'
    );
    expect(result.localThumbUri).toContain('derived/v_fresh.thumb.jpg');
    expect(mockFileCopy).toHaveBeenCalled();
  });

  it('aborts download when signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      cache.fetchAndCache({
        projectId: 'p1',
        versionId: 'v_abort',
        imageUrl: 'https://storage.photopilot.app/v_abort.jpg',
        signal: controller.signal,
      })
    ).rejects.toMatchObject({
      kind: 'cancelled',
      message: 'Download cancelled.',
    });
  });
});
