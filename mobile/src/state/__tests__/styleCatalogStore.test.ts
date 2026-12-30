// The catalogue from the backend: shown from the cache at once, replaced by a
// fresh one, its pictures downloaded once each into local files, and the
// bundled shelf standing whenever any of that is unavailable (plan/19).

const mockDisk = new Map<string, true>(); // uri -> exists
const mockDownload = jest.fn<Promise<void>, [string]>();

jest.mock('expo-file-system', () => {
  const join = (parent: unknown, name?: string) => {
    const base = typeof parent === 'string' ? parent : (parent as { uri: string }).uri;
    return name ? `${base.replace(/\/$/, '')}/${name}` : base;
  };
  class MockFile {
    uri: string;
    constructor(parent: unknown, name?: string) {
      this.uri = join(parent, name);
    }
    get name() {
      return this.uri.split('/').pop() as string;
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    delete() {
      mockDisk.delete(this.uri);
    }
    move(dest: { uri: string }) {
      mockDisk.delete(this.uri);
      mockDisk.set(dest.uri, true);
      this.uri = dest.uri;
    }
    static async downloadFileAsync(url: string, dest: { uri: string }) {
      await mockDownload(url);
      mockDisk.set(dest.uri, true);
      return new MockFile(dest.uri);
    }
  }
  class MockDirectory {
    uri: string;
    constructor(parent: unknown, name?: string) {
      this.uri = join(parent, name);
    }
    get exists() {
      return mockDisk.has(this.uri);
    }
    create() {
      mockDisk.set(this.uri, true);
    }
    list() {
      return [...mockDisk.keys()]
        .filter((u) => u.startsWith(`${this.uri}/`) && !u.slice(this.uri.length + 1).includes('/'))
        .map((u) => new MockFile(u));
    }
  }
  return { File: MockFile, Directory: MockDirectory, Paths: { cache: 'file:///cache' } };
});

const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => mockStore.get(k) ?? null,
    setItem: async (k: string, v: string) => void mockStore.set(k, v),
    removeItem: async (k: string) => void mockStore.delete(k),
  },
}));

const mockFetch = jest.fn<Promise<{ ok: boolean; json: () => Promise<unknown> }>, [string, RequestInit?]>();
const mockToken = jest.fn<Promise<string>, []>();
let mockSession: { authenticatedFetch: typeof mockFetch; getValidToken: typeof mockToken } | null = {
  authenticatedFetch: mockFetch,
  getValidToken: mockToken,
};
jest.mock('../../ai/sessionInstance', () => ({
  get sharedSession() {
    return mockSession;
  },
}));

import type { Style } from '../../domain/styleCatalog';

const asset = (name: string, sha: string, url?: string) => ({ path: `assets/${sha}/${name}`, sha256: sha, ...(url ? { url } : {}) });
const COPY = { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' };

function manifest(withUrls = true) {
  const u = (n: string) => (withUrls ? `https://signed/${n}` : undefined);
  return {
    schemaVersion: 1,
    catalogueId: 'c1',
    generatedAt: 't',
    styles: [
      {
        id: 'pins',
        name: 'Pin sheet',
        description: 'd',
        prompt: 'p',
        creditCost: 20,
        pro: false,
        template: {
          ideas: [{ label: 'x', isTemplate: true, segments: [{ kind: 'text', text: 'hi' }] }],
          generatingStep: 'x',
          copy: COPY,
        },
        assets: { reference: asset('pins.jpg', 'pinsref1', u('pinsref1')), card: asset('pins.webp', 'pinscard', u('pinscard')) },
      },
    ],
  };
}

let timing!: typeof import('../styleCatalogStore')['catalogueTiming'];

/** The one-template manifest, with more templates cloned from it. */
function manyStyles(ids: string[]) {
  const base = manifest();
  const [first] = base.styles;
  return {
    ...base,
    styles: ids.map((id) => ({
      ...first,
      id,
      name: id,
      assets: {
        reference: asset(`${id}.jpg`, `${id}ref1`, `https://signed/${id}ref`),
        card: asset(`${id}.webp`, `${id}card`, `https://signed/${id}card`),
      },
    })),
  };
}

function load() {
  let store!: typeof import('../styleCatalogStore');
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    store = require('../styleCatalogStore');
  });
  // Waits in milliseconds, and no later catch-up passes unless a test asks.
  timing = store.catalogueTiming;
  timing.backoffMs = [0];
  timing.catchUpMs = [];
  return store.useStyleCatalogStore;
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 200));
};

const shelfIds = (s: ReturnType<ReturnType<typeof load>['getState']>) =>
  s.categories.filter((c) => !c.hiddenOnHome).flatMap((c) => c.styles).map((x: Style) => x.id);

describe('styleCatalogStore with a backend catalogue', () => {
  beforeEach(() => {
    mockDisk.clear();
    mockStore.clear();
    mockDownload.mockReset().mockResolvedValue();
    mockFetch.mockReset();
    mockToken.mockReset().mockResolvedValue('token');
    mockSession = { authenticatedFetch: mockFetch, getValidToken: mockToken };
  });

  it('with no backend in the build, keeps the bundled shelf and touches nothing', async () => {
    mockSession = null;
    const use = load();
    await use.getState().hydrate();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(shelfIds(use.getState())).not.toContain('pins');
    expect(shelfIds(use.getState()).length).toBeGreaterThan(3);
  });

  it('shows a catalogue template once its card is a local file, with a file as its reference', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    const use = load();
    await use.getState().hydrate();
    await flush();
    const pins = use.getState().styleById('pins')!;
    expect(pins.afterUri).toBe('file:///cache/templates/pinscard.webp');
    // The card first, then the large reference behind it.
    expect(pins.heroUri).toBe('file:///cache/templates/pinsref1.jpg');
    expect(mockDownload.mock.calls.map((c) => c[0])).toEqual(['https://signed/pinscard', 'https://signed/pinsref1']);
    // Stored for next launch without the links, which expire.
    const stored = mockStore.get('photopilot.catalogue.v1') as string;
    expect(stored).toContain('pins');
    expect(stored).not.toContain('signed');
  });

  it('never downloads a picture it already has', async () => {
    mockDisk.set('file:///cache/templates', true);
    mockDisk.set('file:///cache/templates/pinscard.webp', true);
    mockDisk.set('file:///cache/templates/pinsref1.jpg', true);
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    const use = load();
    await use.getState().hydrate();
    await flush();
    expect(mockDownload).not.toHaveBeenCalled();
    expect(shelfIds(use.getState())).toContain('pins');
  });

  it('launched with no network, shows the cached catalogue from the files already on disk', async () => {
    mockDisk.set('file:///cache/templates', true);
    mockDisk.set('file:///cache/templates/pinscard.webp', true);
    mockStore.set('photopilot.catalogue.v1', JSON.stringify(manifest(false)));
    mockFetch.mockRejectedValue(new Error('offline'));
    const use = load();
    await use.getState().hydrate();
    expect(shelfIds(use.getState())).toEqual(['pins']);
  });

  it('does not let a slow attestation use up the fetch timeout', async () => {
    // A device's first call attests it: ~30 s on an emulator. The request must
    // still be made afterwards, with a signal that has not already fired.
    jest.useFakeTimers();
    try {
      let attested!: () => void;
      mockToken.mockReturnValue(new Promise<string>((resolve) => (attested = () => resolve('token'))));
      let aborted: boolean | undefined;
      mockFetch.mockImplementation(async (_url, init) => {
        aborted = init?.signal?.aborted;
        return { ok: true, json: async () => manifest() };
      });
      const use = load();
      const hydrated = use.getState().hydrate();
      await jest.advanceTimersByTimeAsync(45_000); // well past the fetch timeout (20 s)
      expect(mockFetch).not.toHaveBeenCalled(); // still waiting for the token
      attested();
      await jest.advanceTimersByTimeAsync(1_000);
      await hydrated;
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(aborted).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('says it is syncing from the first request until the pictures are in, then stops', async () => {
    let answer!: (value: { ok: boolean; json: () => Promise<unknown> }) => void;
    mockFetch.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const use = load();
    expect(use.getState().syncing).toBe(false);
    const hydrated = use.getState().hydrate();
    await flush();
    expect(use.getState().syncing).toBe(true); // the catalogue request is still out
    answer({ ok: true, json: async () => manifest() });
    await hydrated;
    await flush();
    expect(use.getState().syncing).toBe(false);
    expect(use.getState().styleById('pins')).toBeDefined();
  });

  it('is not syncing when a failed fetch leaves only the bundled shelf', async () => {
    mockFetch.mockRejectedValue(new Error('offline'));
    const use = load();
    await use.getState().hydrate();
    expect(use.getState().syncing).toBe(false);
  });

  it('a failed fetch and no cache leaves the bundled shelf', async () => {
    mockFetch.mockResolvedValue({ ok: false, json: async () => ({}) });
    const use = load();
    await use.getState().hydrate();
    expect(shelfIds(use.getState())).not.toContain('pins');
  });

  it('a garbage catalogue is ignored', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ schemaVersion: 9 }) });
    const use = load();
    await use.getState().hydrate();
    expect(shelfIds(use.getState())).not.toContain('pins');
    expect(mockStore.has('photopilot.catalogue.v1')).toBe(false);
  });

  it('retries once with a fresh catalogue when downloads fail (expired links)', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    // Every try on the first catalogue's links fails (they are expired); the
    // links of the second catalogue work.
    mockDownload.mockImplementation(async () => {
      if (mockFetch.mock.calls.length < 2) throw new Error('403');
    });
    const use = load();
    await use.getState().hydrate();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(use.getState().styleById('pins')?.afterUri).toBe('file:///cache/templates/pinscard.webp');
  });

  it('fetches every small card before any large picture', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manyStyles(['a', 'b', 'c']) });
    const use = load();
    await use.getState().hydrate();
    await flush();
    const urls = mockDownload.mock.calls.map((c) => c[0]);
    const lastCard = Math.max(...urls.map((u, i) => (u.endsWith('card') ? i : -1)));
    const firstRef = urls.findIndex((u) => u.endsWith('ref'));
    expect(urls.filter((u) => u.endsWith('card'))).toHaveLength(3);
    expect(urls.filter((u) => u.endsWith('ref'))).toHaveLength(3);
    expect(lastCard).toBeLessThan(firstRef);
  });

  it('stops saying "Loading…" once the cards are in, before the large pictures finish', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manyStyles(['a', 'b']) });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    mockDownload.mockImplementation(async (url) => {
      if (url.endsWith('ref')) await held; // the large pictures are slow
    });
    const use = load();
    const done = use.getState().hydrate();
    await flush();
    expect(use.getState().syncing).toBe(false);
    expect(use.getState().styleById('a')?.afterUri).toBe('file:///cache/templates/acard.webp');
    release();
    await done;
  });

  it('a template that is opened jumps the queue of large pictures', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manyStyles(['a', 'b', 'c', 'd']) });
    const started: string[] = [];
    const gates = new Map<string, () => void>();
    mockDownload.mockImplementation(async (url) => {
      started.push(url);
      if (url.endsWith('ref')) await new Promise<void>((resolve) => gates.set(url, resolve));
    });
    const use = load();
    const done = use.getState().hydrate();
    await flush(); // cards in; a's and b's large pictures are in flight (two at a time)
    expect(started.filter((u) => u.endsWith('ref'))).toEqual(['https://signed/aref', 'https://signed/bref']);
    const opened = use.getState().ensureReference('d'); // the person opens d
    await flush();
    expect(started).toContain('https://signed/dref'); // d starts at once, not after c
    gates.get('https://signed/dref')?.();
    gates.get('https://signed/aref')?.();
    gates.get('https://signed/bref')?.();
    await flush();
    gates.get('https://signed/cref')?.();
    await Promise.all([opened, done]);
    expect(started.indexOf('https://signed/dref')).toBeLessThan(started.indexOf('https://signed/cref'));
    expect(use.getState().styleById('d')?.heroUri).toBe('file:///cache/templates/dref1.jpg');
  });

  it('tries a dropped download again before asking for a new catalogue', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    mockDownload.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue();
    const use = load();
    await use.getState().hydrate();
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(use.getState().styleById('pins')?.afterUri).toBe('file:///cache/templates/pinscard.webp');
  });

  it('keeps trying later in the session until the missing pictures arrive', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    mockDownload.mockRejectedValue(new Error('no signal'));
    const use = load();
    timing.catchUpMs = [400]; // after the first pass, and after the flush below
    await use.getState().hydrate();
    await flush();
    expect(use.getState().styleById('pins')).toBeUndefined(); // no card yet, so nothing shown
    mockDownload.mockReset().mockResolvedValue(); // the signal is back
    await new Promise((r) => setTimeout(r, 900));
    expect(use.getState().styleById('pins')?.afterUri).toBe('file:///cache/templates/pinscard.webp');
  });

  it('removes pictures no catalogue names any more, once everything else is fetched', async () => {
    mockDisk.set('file:///cache/templates', true);
    mockDisk.set('file:///cache/templates/old000hash.jpg', true);
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    const use = load();
    await use.getState().hydrate();
    await flush();
    expect(mockDisk.has('file:///cache/templates/old000hash.jpg')).toBe(false);
    expect(mockDisk.has('file:///cache/templates/pinscard.webp')).toBe(true);
  });

  it('ensureReference fetches a reference the background download has not reached', async () => {
    // The card is local, the reference is not (and its link is still known).
    mockFetch.mockResolvedValue({ ok: true, json: async () => manifest() });
    mockDownload.mockImplementation(async (url) => {
      if (url.endsWith('pinsref1')) throw new Error('slow link');
    });
    const use = load();
    await use.getState().hydrate();
    await flush();
    expect(use.getState().styleById('pins')?.heroUri).toMatch(/^https:/);
    mockDownload.mockReset().mockResolvedValue();
    await use.getState().ensureReference('pins');
    expect(use.getState().styleById('pins')?.heroUri).toBe('file:///cache/templates/pinsref1.jpg');
  });
});
