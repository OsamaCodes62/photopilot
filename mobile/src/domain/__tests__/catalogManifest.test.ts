import {
  applyManifest,
  manifestStyles,
  assetsInDownloadOrder,
  cardsInDownloadOrder,
  isSafePath,
  localFileName,
  parseManifest,
  withoutUrls,
} from '../catalogManifest';
import type { AssetResolver, CatalogManifest, ManifestAsset, ManifestStyle } from '../catalogManifest';
import { keepNames, syncAssets } from '../templateDownloads';
import type { Category } from '../styleCatalog';

const asset = (name: string, sha = name.replace(/\W/g, '') + 'hash', url?: string): ManifestAsset => ({
  path: `assets/${sha}/${name}`,
  sha256: sha,
  ...(url ? { url } : {}),
});

const style = (id: string, over: Partial<ManifestStyle> = {}): ManifestStyle => ({
  id,
  name: id,
  description: 'd',
  prompt: 'p',
  creditCost: 20,
  pro: false,
  assets: { reference: asset(`${id}.jpg`), card: asset(`${id}.webp`) },
  ...over,
});

const manifest = (styles: unknown[], over: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  catalogueId: 'c1',
  generatedAt: '2026-10-24T00:00:00Z',
  styles,
  ...over,
});

const COPY = { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' };
const textSpec = {
  ideas: [{ label: 'x', isTemplate: true, segments: [{ kind: 'text', text: 'hi' }] }],
  generatingStep: 'x',
  copy: COPY,
};

describe('parseManifest', () => {
  it('accepts a well-formed manifest', () => {
    const parsed = parseManifest(manifest([style('a'), style('b')]));
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['a different schema version', manifest([style('a')], { schemaVersion: 3 })],
    ['no styles array', manifest([style('a')], { styles: 'x' })],
    ['no usable style', manifest([{ id: 'broken' }])],
    ['no catalogue id', manifest([style('a')], { catalogueId: 5 })],
  ])('rejects %s whole', (_why, json) => {
    expect(parseManifest(json)).toBeNull();
  });

  it('skips one bad style and keeps the rest', () => {
    const parsed = parseManifest(manifest([style('a'), { id: 'b' }, style('c')]));
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['a', 'c']);
  });

  it('skips a duplicate id, an unsafe path and a bad hash', () => {
    const bad = (path: string, sha256 = 'okhash') => style('x', { assets: { reference: { path, sha256 } } });
    const parsed = parseManifest(
      manifest([style('a'), style('a'), bad('../escape.jpg'), bad('catalog.json'), bad('assets/a/b.jpg', 'no spaces!'), style('ok')])
    );
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['a', 'ok']);
  });

  it('skips a style that needs a capability this app lacks, and keeps one it has', () => {
    const parsed = parseManifest(
      manifest([
        style('future', { requires: ['list@1', 'time-travel@9'] }),
        style('now', { requires: ['list@1', 'optional@1'], template: undefined }),
      ])
    );
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['now']);
  });

  it('skips a template whose sentence uses an unknown segment kind or breaks the publish checks', () => {
    const unknownKind = { ...textSpec, ideas: [{ label: 'x', isTemplate: true, segments: [{ kind: 'hologram' }] }] };
    const imageInOptional = {
      ...textSpec,
      inputs: [{ kind: 'text', key: 'k', required: false }],
      ideas: [
        { label: 'x', isTemplate: true, segments: [{ kind: 'optional', key: 'k', segments: [{ kind: 'image', role: 'photo' }] }] },
      ],
    };
    const unusedInput = { ...textSpec, inputs: [{ kind: 'text', key: 'ghost', required: false }] };
    const parsed = parseManifest(
      manifest([
        style('ok', { template: textSpec as never }),
        style('a', { template: unknownKind as never }),
        style('b', { template: imageInOptional as never }),
        style('c', { template: unusedInput as never }),
      ])
    );
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['ok']);
  });

  it('skips a template whose inputs are malformed in a way that would throw, and keeps the rest', () => {
    const noOptions = { ...textSpec, inputs: [{ kind: 'choice', key: 'k', required: true }], ideas: [{ label: 'x', isTemplate: true, segments: [{ kind: 'blank', key: 'k', placeholder: 'p', defaultValue: '' }] }] };
    const noMax = { ...textSpec, inputs: [{ kind: 'list', key: 'k', required: true }], ideas: [{ label: 'x', isTemplate: true, segments: [{ kind: 'list', key: 'k', placeholder: 'p' }] }] };
    const parsed = parseManifest(
      manifest([style('ok'), style('a', { template: noOptions as never }), style('b', { template: noMax as never })])
    );
    expect(parsed?.categories[0].styles.map((s) => s.id)).toEqual(['ok']);
  });

  it('keeps a variant, drops a bad one, and allows one level only', () => {
    const parsed = parseManifest(
      manifest([style('a', { variants: [style('a2'), { id: 'a3' } as never, style('a4', { variants: [style('deep')] })] })])
    );
    expect(parsed?.categories[0].styles[0].variants?.map((v) => v.id)).toEqual(['a2']);
  });
});

describe('paths', () => {
  it('only plain paths under assets/', () => {
    expect(isSafePath('assets/ab/x.jpg')).toBe(true);
    for (const bad of ['catalog.json', '/assets/x', 'assets/../x', 'assets//x', 'assets\\x', '', null]) {
      expect(isSafePath(bad)).toBe(false);
    }
  });
  it('names a local file by its hash and extension', () => {
    expect(localFileName(asset('post-cull.webp', 'abcd1234'))).toBe('abcd1234.webp');
    expect(localFileName({ path: 'assets/x/noext', sha256: 'abcd1234' })).toBe('abcd1234.bin');
  });
});

describe('download order', () => {
  const m = parseManifest(
    manifest([
      style('a', { assets: { reference: asset('a.jpg'), card: asset('a.webp'), examples: [asset('a2.jpg')] }, variants: [style('a-v')] }),
      style('b'),
    ])
  ) as CatalogManifest;

  it('cards first, then references, then examples, each once', () => {
    const order = assetsInDownloadOrder(m).map((a) => a.path.split('/').pop());
    expect(order).toEqual(['a.webp', 'a-v.webp', 'b.webp', 'a.jpg', 'a-v.jpg', 'b.jpg', 'a2.jpg']);
  });
  it('a launch fetches the cards only, variants included', () => {
    expect(cardsInDownloadOrder(m).map((a) => a.path.split('/').pop())).toEqual(['a.webp', 'a-v.webp', 'b.webp']);
  });
  it('never lists the same hash twice', () => {
    const shared = asset('s.jpg', 'samehash');
    const dup = { ...m, categories: [{ id: 'c', name: 'C', layout: 'scroller' as const, styles: [style('x', { assets: { reference: shared, card: shared } })] }] };
    expect(assetsInDownloadOrder(dup)).toHaveLength(1);
  });
  it('drops links when stored', () => {
    const withUrl = { ...m, categories: [{ id: 'c', name: 'C', layout: 'scroller' as const, styles: [style('x', { assets: { reference: asset('x.jpg', 'xhash11', 'https://signed') } })] }] };
    expect(JSON.stringify(withoutUrls(withUrl))).not.toContain('signed');
    expect(withoutUrls(withUrl).categories[0].styles[0].assets.reference.sha256).toBe('xhash11');
  });
});

describe('applyManifest', () => {
  const resolver = (cards: Record<string, string>): AssetResolver => ({
    card: (s) => cards[s.id] ?? null,
    reference: (s) => (cards[s.id] ? `ref:${s.id}` : null),
    examples: (s) => (s.assets.examples ?? []).map((a) => `ex:${a.sha256}`),
  });

  it('draws the styles that can be drawn', () => {
    const m = parseManifest(manifest([style('a'), style('b')])) as CatalogManifest;
    const out = applyManifest(m, resolver({ a: 'file:///a.webp' }));
    expect(out[0].styles.map((s) => s.id)).toEqual(['a']); // b has no card yet
    expect(out[0].styles[0]).toMatchObject({ afterUri: 'file:///a.webp', heroUri: 'ref:a', beforeUri: null });
    expect('assets' in out[0].styles[0]).toBe(false);
  });
  it('carries examples and variants through', () => {
    const m = parseManifest(
      manifest([style('a', { assets: { reference: asset('a.jpg'), card: asset('a.webp'), examples: [asset('e.jpg')] }, variants: [style('a2'), style('a3')] })])
    ) as CatalogManifest;
    const out = applyManifest(m, resolver({ a: 'c', a2: 'c2' }));
    expect(out[0].styles[0].exampleUris).toHaveLength(1);
    expect(out[0].styles[0].variants?.map((v) => v.id)).toEqual(['a2']);
  });
  it('makes one row per category, in order, and hides a row with nothing drawable yet', () => {
    const m = parseManifest({
      schemaVersion: 2,
      catalogueId: 'c2',
      generatedAt: 'x',
      categories: [
        { id: 'pets', name: 'Pets', layout: 'wide', styles: [style('dog')] },
        { id: 'later', name: 'Later', layout: 'grid', styles: [style('slow')] },
        { id: 'party', name: 'Party', layout: 'zigzag', styles: [style('cake'), style('hat')] },
      ],
    }) as CatalogManifest;
    const out = applyManifest(m, resolver({ dog: 'd', cake: 'c', hat: 'h' }));
    expect(out.map((c) => [c.id, c.name, c.layout, c.styles.map((s) => s.id)])).toEqual([
      ['pets', 'Pets', 'wide', ['dog']],
      ['party', 'Party', 'scroller', ['cake', 'hat']], // an unknown layout falls back
    ]);
  });
});

describe('trending', () => {
  const cats = (trending: unknown) => ({
    schemaVersion: 2,
    catalogueId: 'c3',
    generatedAt: 'x',
    categories: [
      { id: 'pets', name: 'Pets', layout: 'scroller', styles: [style('dog'), style('cat')] },
      { id: 'party', name: 'Party', layout: 'scroller', styles: [style('cake'), style('hat')] },
    ],
    ...(trending === undefined ? {} : { trending }),
  });
  const resolver: AssetResolver = {
    card: (s) => `card:${s.id}`,
    reference: (s) => `ref:${s.id}`,
    examples: () => [],
  };

  it('puts a mix from different categories first, in the picked order, and keeps them where they were', () => {
    const m = parseManifest(cats({ ids: ['hat', 'dog', 'cake'] })) as CatalogManifest;
    const out = applyManifest(m, resolver);
    expect(out.map((c) => c.id)).toEqual(['trending', 'pets', 'party']);
    expect(out[0]).toMatchObject({ name: 'Trending', layout: 'scroller' });
    expect(out[0].styles.map((x) => x.id)).toEqual(['hat', 'dog', 'cake']);
    expect(out[1].styles.map((x) => x.id)).toEqual(['dog', 'cat']);
  });
  it('leaves out a pick that is gone or has no picture yet, and shows no row when nothing is left', () => {
    const half: AssetResolver = { ...resolver, card: (s) => (s.id === 'hat' ? null : `card:${s.id}`) };
    const m = parseManifest(cats({ ids: ['ghost', 'hat', 'cake'] })) as CatalogManifest;
    expect(applyManifest(m, half)[0].styles.map((x) => x.id)).toEqual(['cake']);
    const none = parseManifest(cats({ ids: ['ghost'] })) as CatalogManifest;
    expect(applyManifest(none, resolver).map((c) => c.id)).toEqual(['pets', 'party']);
  });
  it('is absent, empty or malformed without harm', () => {
    for (const bad of [undefined, {}, { ids: [] }, { ids: 'dog' }, 'dog', { ids: [1, null] }]) {
      const m = parseManifest(cats(bad)) as CatalogManifest;
      expect(m.trending).toBeUndefined();
      expect(applyManifest(m, resolver).map((c) => c.id)).toEqual(['pets', 'party']);
    }
    expect((parseManifest(cats({ ids: ['dog', 'dog', 'cat'] })) as CatalogManifest).trending).toEqual({ ids: ['dog', 'cat'] });
  });
  it('survives being stored without links', () => {
    const m = parseManifest(cats({ ids: ['dog'] })) as CatalogManifest;
    expect(withoutUrls(m).trending).toEqual({ ids: ['dog'] });
  });
});

describe('tags', () => {
  const resolver: AssetResolver = { card: (s) => `card:${s.id}`, reference: (s) => `ref:${s.id}`, examples: () => [] };
  const shelf = (over: Partial<ManifestStyle> = {}) => ({
    schemaVersion: 2,
    catalogueId: 't',
    generatedAt: 'x',
    categories: [
      { id: 'couples', name: 'Couples', layout: 'scroller', styles: [style('pair', over), style('duo')] },
      { id: 'vintage', name: 'Vintage', layout: 'scroller', styles: [style('sepia')] },
      { id: 'makeup', name: 'Makeup', layout: 'scroller', styles: [style('glam')] },
    ],
  });
  const rows = (m: unknown) => Object.fromEntries(applyManifest(parseManifest(m) as CatalogManifest, resolver).map((c) => [c.id, c.styles.map((x) => x.id)]));

  it('fills a category that has no templates of its own from the tags, and hides it when nothing is tagged into it', () => {
    const m = shelf({ tags: ['weddings'] });
    m.categories.push({ id: 'weddings', name: 'Weddings', layout: 'scroller', styles: [] }, { id: 'unused', name: 'Unused', layout: 'scroller', styles: [] });
    expect(rows(m)).toEqual({ couples: ['pair', 'duo'], vintage: ['sepia'], makeup: ['glam'], weddings: ['pair'] });
  });

  it('shows a template in its own category and in every category its tags name', () => {
    expect(rows(shelf({ tags: ['vintage', 'makeup'] }))).toEqual({
      couples: ['pair', 'duo'],
      vintage: ['sepia', 'pair'], // its own templates first
      makeup: ['glam', 'pair'],
    });
  });
  it('ignores its own category, repeats and categories that do not exist', () => {
    expect(rows(shelf({ tags: ['couples', 'vintage', 'vintage', 'nowhere'] }))).toEqual({
      couples: ['pair', 'duo'],
      vintage: ['sepia', 'pair'],
      makeup: ['glam'],
    });
  });
  it('treats malformed tags as none, and keeps the template', () => {
    for (const bad of ['vintage', [1], [''], {}]) {
      expect(rows(shelf({ tags: bad as unknown as string[] }))).toEqual({ couples: ['pair', 'duo'], vintage: ['sepia'], makeup: ['glam'] });
    }
  });
  it('the template is one object wherever it shows, so a picture arriving updates every row', () => {
    const out = applyManifest(parseManifest(shelf({ tags: ['vintage'] })) as CatalogManifest, resolver);
    expect(out[0].styles[0]).toBe(out[1].styles[1]);
  });
  it('a trending pick has its card fetched before any other', () => {
    const m = parseManifest({ ...shelf(), trending: { ids: ['glam', 'sepia'] } }) as CatalogManifest;
    expect(cardsInDownloadOrder(m).map((a) => a.path.split('/').pop())).toEqual(['glam.webp', 'sepia.webp', 'pair.webp', 'duo.webp']);
  });
});

describe('categories in the manifest', () => {
  it('reads a flat version-1 catalogue as one "Start here" category', () => {
    const parsed = parseManifest(manifest([style('a')])) as CatalogManifest;
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.categories.map((c) => [c.id, c.name, c.layout])).toEqual([['start-here', 'Start here', 'scroller']]);
  });
  it('drops a category with no usable template, a repeated category id and a template repeated across categories', () => {
    const parsed = parseManifest({
      schemaVersion: 2,
      catalogueId: 'c',
      generatedAt: 'x',
      categories: [
        { id: 'a', name: 'A', layout: 'scroller', styles: [style('one')] },
        { id: 'a', name: 'Again', layout: 'scroller', styles: [style('two')] },
        { id: 'empty', name: 'Empty', layout: 'scroller', styles: [{ id: 'broken' }] },
        { id: 'b', name: 'B', layout: 'grid', styles: [style('one'), style('three')] },
      ],
    }) as CatalogManifest;
    expect(parsed.categories.map((c) => [c.id, c.styles.map((s) => s.id)])).toEqual([
      ['a', ['one']],
      ['b', ['three']],
    ]);
  });
  it('lists every picture of every category for download', () => {
    const parsed = parseManifest({
      schemaVersion: 2,
      catalogueId: 'c',
      generatedAt: 'x',
      categories: [
        { id: 'a', name: 'A', layout: 'scroller', styles: [style('one')] },
        { id: 'b', name: 'B', layout: 'scroller', styles: [style('two')] },
      ],
    }) as CatalogManifest;
    expect(assetsInDownloadOrder(parsed).length).toBeGreaterThan(0);
    expect(manifestStyles(parsed).map((s) => s.id)).toEqual(['one', 'two']);
  });
});

describe('syncAssets', () => {
  const a = asset('a.webp', 'ahash111', 'https://signed/a');
  const b = asset('b.webp', 'bhash111', 'https://signed/b');
  const c = asset('c.webp', 'chash111'); // no link

  it('fetches what is missing, in order, and reports each as it lands', async () => {
    const disk = new Map<string, string>([[localFileName(b), 'file:///b']]);
    const log: string[] = [];
    const result = await syncAssets(
      [a, b, c],
      {
        existing: (n) => disk.get(n) ?? null,
        download: async (url, n) => {
          log.push(url);
          disk.set(n, `file:///${n}`);
          return `file:///${n}`;
        },
      },
      { concurrency: 1, onFile: (x) => log.push(`got ${x.sha256}`) }
    );
    expect(log).toEqual(['https://signed/a', 'got ahash111', 'got bhash111']);
    expect(result).toMatchObject({ available: 2, fetched: 1 });
    expect(result.failed.map((x) => x.sha256)).toEqual(['chash111']); // no link
  });
  it('a failed download is reported, and the others still finish', async () => {
    const result = await syncAssets([a, b], {
      existing: () => null,
      download: async (url, n) => {
        if (url.endsWith('/a')) throw new Error('403');
        return `file:///${n}`;
      },
    });
    expect(result.available).toBe(1);
    expect(result.failed.map((x) => x.sha256)).toEqual(['ahash111']);
  });
  it('tries a download again after a wait, and only then reports it failed', async () => {
    const waits: number[] = [];
    let calls = 0;
    const flaky = await syncAssets([a], {
      existing: () => null,
      download: async (_u, n) => {
        calls += 1;
        if (calls < 3) throw new Error('timeout');
        return `file:///${n}`;
      },
    }, { attempts: 3, backoffMs: [100, 300], wait: async (ms) => void waits.push(ms) });
    expect(flaky).toMatchObject({ available: 1, fetched: 1, failed: [] });
    expect(waits).toEqual([100, 300]);

    calls = 0;
    const dead = await syncAssets([a], {
      existing: () => null,
      download: async () => {
        calls += 1;
        throw new Error('offline');
      },
    }, { attempts: 3, wait: async () => undefined });
    expect(calls).toBe(3);
    expect(dead.failed).toHaveLength(1);
  });
  it('does not retry an asset that has no link', async () => {
    let calls = 0;
    const result = await syncAssets([c], { existing: () => null, download: async () => { calls += 1; return 'x'; } }, { attempts: 3, wait: async () => undefined });
    expect(calls).toBe(0);
    expect(result.failed).toHaveLength(1);
  });
  it('runs fewer downloads at once after one fails, so a weak link is not shared four ways', async () => {
    let running = 0;
    const peaks: number[] = [];
    let failedOnce = false;
    const many = Array.from({ length: 16 }, (_, i) => asset(`g${i}.webp`, `hash111${i}`, `https://signed/${i}`));
    await syncAssets(many, {
      existing: () => null,
      download: async (_u, n) => {
        running += 1;
        peaks.push(running);
        await new Promise((r) => setTimeout(r, 2));
        running -= 1;
        if (!failedOnce) {
          failedOnce = true;
          throw new Error('timeout');
        }
        return n;
      },
    }, { concurrency: 4, attempts: 2, wait: async () => undefined });
    // After the failure only two workers remain, so the tail never exceeds 2.
    expect(Math.max(...peaks.slice(-8))).toBeLessThanOrEqual(2);
    expect(Math.max(...peaks)).toBe(4);
  });
  it('runs several at once but no more than the limit', async () => {
    let running = 0;
    let peak = 0;
    const many = Array.from({ length: 9 }, (_, i) => asset(`f${i}.webp`, `hash000${i}`, `https://signed/${i}`));
    await syncAssets(many, {
      existing: () => null,
      download: async (_u, n) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 1));
        running -= 1;
        return n;
      },
    }, { concurrency: 3 });
    expect(peak).toBe(3);
  });
  it('stops starting new downloads once cancelled', async () => {
    let started = 0;
    const many = Array.from({ length: 6 }, (_, i) => asset(`f${i}.webp`, `hash000${i}`, `https://signed/${i}`));
    await syncAssets(many, { existing: () => null, download: async (_u, n) => { started += 1; return n; } }, { concurrency: 1, cancelled: () => started >= 2 });
    expect(started).toBe(2);
  });
  it('knows which files to keep', () => {
    expect([...keepNames([a, b])].sort()).toEqual(['ahash111.webp', 'bhash111.webp']);
  });
});
