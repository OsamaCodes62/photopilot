// mobile/src/state/styleCatalogStore.ts
//
// Home's style gallery content.
//
// `Design/design_handoff_home_rn/README.md` §"Content model" asks for a
// catalogue that is "remote-configured, cached on disk, and shipped with a
// small bundled seed so Home is never empty on first launch with no
// network". Only the last of those three exists: there is no catalogue
// endpoint, so `hydrate` resolves straight to `SEED_CATEGORIES` and the
// on-disk cache has nothing to cache. The seam is here so that adding the
// fetch is a change to this file and no other.
//
// Bundled template references (src/assets/templates) are the one thing the
// seed cannot carry as a plain uri. A reference is uploaded at generate time
// like any photo the user attached, so it has to be a readable local file on
// every platform — which a bare `require` is not in an Android release build
// (it resolves to a resource name). expo-asset copies it into the cache and
// hands back a `file://` uri; until that finishes, the asset's own uri is
// used, which is enough to DISPLAY it everywhere and to upload it in
// development (where it is served by Metro).
import { AppState } from 'react-native';
import { create } from 'zustand';
import { Asset } from 'expo-asset';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import { sharedSession } from '../ai/sessionInstance';
import { Category, SEED_CATEGORIES, Style, findStyle } from '../domain/styleCatalog';
import {
  cardsInDownloadOrder,
  detailAssetsInDownloadOrder,
  applyManifest,
  assetsInDownloadOrder,
  localFileName,
  manifestStyles,
  parseManifest,
  withTagged,
  withoutUrls,
} from '../domain/catalogManifest';
import type { AssetResolver, CatalogManifest, ManifestAsset, ManifestStyle } from '../domain/catalogManifest';
import { keepNames, syncAssets } from '../domain/templateDownloads';
import { TEMPLATE_EXAMPLE_ASSETS, TEMPLATE_CARD_ASSETS, TEMPLATE_REFERENCE_ASSETS } from '../assets/templates';

/** The seed as far as the app can draw it with no network: the templates
 *  whose pictures are bundled. (Today that is all of them; the rest of the
 *  shelf will come from the catalogue once the bundle is trimmed.) */
function bundledSeed(): Category[] {
  const has = (s: Style) => TEMPLATE_REFERENCE_ASSETS[s.id] !== undefined;
  return withTagged(
    SEED_CATEGORIES.map((c) =>
      c.hiddenOnHome
        ? c
        : { ...c, styles: c.styles.filter(has).map((s) => (s.variants ? { ...s, variants: s.variants.filter(has) } : s)) }
    )
  );
}

function withHeroes(categories: Category[], uriFor: (styleId: string) => string | null): Category[] {
  const withHero = (s: Style): Style => {
    const uri = uriFor(s.id);
    // Illustration only — these are never attached to an edit, so an
    // undownloaded one is harmless and simply gets filtered out.
    const exampleUris = (TEMPLATE_EXAMPLE_ASSETS[s.id] ?? [])
      .map((mod) => {
        const asset = Asset.fromModule(mod);
        return asset.localUri ?? asset.uri;
      })
      .filter((u): u is string => Boolean(u));
    // A variant is a template of its own with its own reference, keyed by
    // its own id — so it gets the same treatment, one level down.
    const variants = s.variants?.map(withHero);
    const next = variants ? { ...s, exampleUris, variants } : { ...s, exampleUris };
    // The reference is also the card image — it is the only picture of what
    // the template makes until real before/after art exists — at card size.
    return uri ? { ...next, heroUri: uri, afterUri: s.afterUri ?? cardUri(s.id) ?? uri } : next;
  };
  return categories.map((category) => ({ ...category, styles: category.styles.map(withHero) }));
}

/** The card-size copy's uri; display only, so it is never downloaded. */
function cardUri(styleId: string): string | null {
  const mod = TEMPLATE_CARD_ASSETS[styleId];
  if (mod === undefined) return null;
  const asset = Asset.fromModule(mod);
  return asset.localUri ?? asset.uri;
}

function bundledUri(styleId: string): string | null {
  const mod = TEMPLATE_REFERENCE_ASSETS[styleId];
  if (mod === undefined) return null;
  const asset = Asset.fromModule(mod);
  return asset.localUri ?? asset.uri;
}

async function downloadedHeroes(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    Object.entries(TEMPLATE_REFERENCE_ASSETS).map(async ([styleId, mod]) => {
      try {
        const asset = await Asset.fromModule(mod).downloadAsync();
        if (asset.localUri) out[styleId] = asset.localUri;
      } catch {
        // Keep the undownloaded uri — still displayable, and still
        // uploadable anywhere but an Android release build.
      }
    })
  );
  return out;
}

// ------------------------------------------------------------ CDN catalogue
//
// plan/19. The published catalogue (names, prompts, input forms, pictures)
// comes from the backend, which reads it from a private bucket and puts a
// short-lived link on every picture. Each picture is downloaded once, into the
// cache folder under its content hash, and the screens only ever see local
// files. The catalogue is cached on disk (without the expiring links), so a
// launch with no network still shows the whole shelf. With no backend in this
// build, or a failed fetch and no cache, the bundled shelf stands.

const CACHE_KEY = 'photopilot.catalogue.v1';
// The first request after the backend starts signs every picture link (about a
// second now, six when it was done one at a time) and a phone's network may be
// slow, so this is generous; it only guards against a request that never answers.
const FETCH_TIMEOUT_MS = 20_000;
const DOWNLOAD_CONCURRENCY = 4;
// A picture gets three tries (now, +1 s, +3 s) before it is given up on, and
// what is still missing is tried again later in the session, not only at the
// next launch: a phone on a weak or dropping connection should end up with the
// whole shelf without being reopened.
const DOWNLOAD_ATTEMPTS = 3;
// The large pictures trickle in behind the cards, two at a time, and stand
// aside whenever the person opens a template (see `priorityActive`).
const DETAIL_CONCURRENCY = 2;
/** Mutable only so tests can run the waits in milliseconds. */
export const catalogueTiming = {
  /** Waits between a picture's tries. */
  backoffMs: [1_000, 3_000],
  /** Waits before each later catch-up pass; one entry per pass. */
  catchUpMs: [20_000, 60_000, 180_000],
};

let remoteManifest: CatalogManifest | null = null;
/** When the links on `remoteManifest` were issued. They expire after an hour,
 *  so an app left open longer must ask again before it downloads anything. */
let linksIssuedAt = 0;
const LINK_MAX_AGE_MS = 40 * 60_000;
/** File name (hash + extension) -> local uri, for what is on disk now. */
const localFiles = new Map<string, string>();

function templatesDir(): Directory {
  return new Directory(Paths.cache, 'templates');
}

function ensureTemplatesDir(): Directory {
  const dir = templatesDir();
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

function scanLocalFiles(): void {
  localFiles.clear();
  try {
    const dir = templatesDir();
    if (!dir.exists) return;
    for (const entry of dir.list()) {
      // `.part` is a download that never finished.
      if (entry instanceof File && !entry.name.endsWith('.part')) localFiles.set(entry.name, entry.uri);
    }
  } catch {
    // An unreadable cache folder is an empty one.
  }
}

async function downloadInto(url: string, fileName: string): Promise<string> {
  const dir = ensureTemplatesDir();
  // Fetched under a temporary name and renamed once complete, so a download
  // cut short never leaves a file a screen would try to draw.
  const part = new File(dir, `${fileName}.part`);
  if (part.exists) part.delete();
  const downloaded = await File.downloadFileAsync(url, part, { idempotent: true });
  const final = new File(dir, fileName);
  if (final.exists) final.delete();
  downloaded.move(final);
  return final.uri;
}

function removeUnused(keep: Set<string>): void {
  try {
    for (const entry of templatesDir().list()) {
      if (entry instanceof File && !keep.has(entry.name)) {
        entry.delete();
        localFiles.delete(entry.name);
      }
    }
  } catch {
    // Housekeeping only.
  }
}

/** Local file, then bundled, then anything displayable. */
const resolver: AssetResolver = {
  card(style: ManifestStyle) {
    const asset = style.assets.card ?? style.assets.reference;
    return localFiles.get(localFileName(asset)) ?? cardUri(style.id) ?? bundledUri(style.id);
  },
  reference(style: ManifestStyle) {
    return localFiles.get(localFileName(style.assets.reference)) ?? bundledUri(style.id) ?? style.assets.reference.url ?? null;
  },
  examples(style: ManifestStyle) {
    // A file once it is downloaded, its link until then (examples are only
    // fetched when a template is opened).
    const local = (style.assets.examples ?? [])
      .map((a: ManifestAsset) => localFiles.get(localFileName(a)) ?? a.url)
      .filter((u): u is string => Boolean(u));
    if (local.length > 0) return local;
    return (TEMPLATE_EXAMPLE_ASSETS[style.id] ?? [])
      .map((mod) => Asset.fromModule(mod))
      .map((asset) => asset.localUri ?? asset.uri)
      .filter((u): u is string => Boolean(u));
  },
};

function currentCategories(local?: Record<string, string>): Category[] {
  const uriFor = (id: string) => local?.[id] ?? bundledUri(id);
  if (!remoteManifest) return withHeroes(bundledSeed(), uriFor);
  return applyManifest(remoteManifest, resolver);
}

async function readCachedCatalogue(): Promise<CatalogManifest | null> {
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    return raw ? parseManifest(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

/** The catalogue with its links, from the backend; `null` on any failure. */
async function fetchCatalogue(): Promise<CatalogManifest | null> {
  const session = sharedSession;
  if (!session) return null;
  try {
    // The device's first call attests it, which can take far longer than the
    // fetch should (about 30 s where Play Integrity is unavailable, such as an
    // emulator). That wait is not the fetch: `authenticatedFetch` waits for
    // the token BEFORE it sends anything, so a timeout started up front would
    // fire during attestation and the request would never be made.
    await session.getValidToken();
  } catch (error) {
    warn('no session token', error);
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await session.authenticatedFetch('/v1/templates/catalog', { signal: controller.signal });
    if (!response.ok) {
      warn('catalogue request refused', `HTTP ${response.status}`);
      return null;
    }
    const parsed = parseManifest(await response.json());
    if (!parsed) warn('catalogue rejected', 'not a usable manifest');
    else linksIssuedAt = Date.now();
    return parsed;
  } catch (error) {
    warn('catalogue request failed', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const PUBLISH_BATCH_MS = 150;

/** A failure worth finding later. Nothing here may break the shelf, so every
 *  catch below is quiet to the person and loud in the log. */
function warn(what: string, error: unknown): void {
  console.warn(`[templates] ${what}:`, error instanceof Error ? error.message : String(error));
}

/** Downloads in progress, by file name: a picture asked for twice (the
 *  background queue and a template just opened) is fetched once. */
const inFlight = new Map<string, Promise<string>>();

function downloadAsset(url: string, fileName: string): Promise<string> {
  const running = inFlight.get(fileName);
  if (running) return running;
  const job = (async () => {
    try {
      const uri = await downloadInto(url, fileName);
      localFiles.set(fileName, uri);
      return uri;
    } catch (error) {
      warn(`download of ${fileName} failed`, error);
      throw error;
    }
  })().finally(() => inFlight.delete(fileName));
  inFlight.set(fileName, job);
  return job;
}

/** How many "the person opened this template" fetches are running. The
 *  background queue starts nothing new while there is one, so a slow link goes
 *  to the picture on screen first. */
let priorityActive = 0;

async function waitForPriority(): Promise<void> {
  while (priorityActive > 0) await new Promise<void>((resolve) => setTimeout(resolve, 100));
}

/** Brings the catalogue and its pictures up to date, publishing the shelf as it
 *  improves: the cached catalogue first, the fresh one when it lands, then the
 *  pictures as each arrives (batched, so a burst is one re-render, not
 *  twenty). Never throws: any failure leaves the shelf as it was. */
async function syncRemoteCatalogue(
  publish: (categories: Category[]) => void,
  cardsDone: () => void = () => undefined
): Promise<boolean> {
  try {
    ensureTemplatesDir();
    scanLocalFiles();
    const cached = await readCachedCatalogue();
    if (cached) {
      remoteManifest = cached;
      publish(currentCategories());
    }
    const fresh = await fetchCatalogue();
    if (!fresh) return false;
    remoteManifest = fresh;
    AsyncStorage.setItem(CACHE_KEY, JSON.stringify(withoutUrls(fresh))).catch(() => undefined);
    publish(currentCategories());

    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        publish(currentCategories());
      }, PUBLISH_BATCH_MS);
    };
    const deps = { existing: (name: string) => localFiles.get(name) ?? null, download: downloadAsset };
    const options = {
      concurrency: DOWNLOAD_CONCURRENCY,
      attempts: DOWNLOAD_ATTEMPTS,
      backoffMs: catalogueTiming.backoffMs,
      onFile: (asset: ManifestAsset, uri: string) => {
        localFiles.set(localFileName(asset), uri);
        schedule();
      },
    };
    const detailOptions = { ...options, concurrency: DETAIL_CONCURRENCY, beforeEach: waitForPriority };
    // Every small card first, so Home fills in; then the large pictures in the
    // background. Returns what could not be fetched.
    const runPhases = async (manifest: CatalogManifest, announce: boolean): Promise<ManifestAsset[]> => {
      const cards = await syncAssets(cardsInDownloadOrder(manifest), deps, options);
      if (timer) clearTimeout(timer);
      timer = null;
      publish(currentCategories());
      if (announce) cardsDone();
      const detail = await syncAssets(detailAssetsInDownloadOrder(manifest), deps, detailOptions);
      return [...cards.failed, ...detail.failed];
    };
    let failed = await runPhases(fresh, true);
    if (failed.length > 0) {
      // The links may have expired mid-download: one more catalogue, one more
      // try for what is still missing.
      const again = await fetchCatalogue();
      if (again) {
        remoteManifest = again;
        failed = await runPhases(again, false);
      }
    }
    if (timer) clearTimeout(timer);
    publish(currentCategories());
    // Only when nothing is missing: otherwise a half-known catalogue would
    // delete pictures the next launch could still use.
    if (failed.length === 0 && remoteManifest) removeUnused(keepNames(assetsInDownloadOrder(remoteManifest)));
    return failed.length === 0;
  } catch (error) {
    warn('catalogue sync failed', error);
    return false;
  }
}

// ------------------------------------------------------------ catching up
//
// A sync that ends with the catalogue unreachable or pictures missing is run
// again after 20 s, 1 min and 3 min, and whenever the app returns to the
// foreground. Silent (no "Loading…"), at most one at a time, and it stops as
// soon as everything is local.

let catchUpRound = 0;
let catchUpTimer: ReturnType<typeof setTimeout> | null = null;
let catchUpRunning = false;
let incomplete = false;
let appStateWatching = false;

async function catchUp(publish: (categories: Category[]) => void): Promise<void> {
  if (catchUpRunning) return;
  catchUpRunning = true;
  try {
    incomplete = !(await syncRemoteCatalogue(publish));
  } finally {
    catchUpRunning = false;
  }
  if (incomplete) scheduleCatchUp(publish);
}

function scheduleCatchUp(publish: (categories: Category[]) => void): void {
  if (catchUpTimer || catchUpRound >= catalogueTiming.catchUpMs.length) return;
  catchUpTimer = setTimeout(() => {
    catchUpTimer = null;
    catchUpRound += 1;
    void catchUp(publish);
  }, catalogueTiming.catchUpMs[catchUpRound]);
}

/** Called after the first sync: arms the retries if anything is missing. */
function armCatchUp(complete: boolean, publish: (categories: Category[]) => void): void {
  incomplete = !complete;
  if (!incomplete) return;
  scheduleCatchUp(publish);
  if (appStateWatching) return;
  appStateWatching = true;
  AppState.addEventListener('change', (state) => {
    if (state !== 'active' || !incomplete || catchUpRunning) return;
    if (catchUpTimer) clearTimeout(catchUpTimer);
    catchUpTimer = null;
    void catchUp(publish);
  });
}

function findManifestStyle(manifest: CatalogManifest | null, styleId: string): ManifestStyle | undefined {
  for (const style of manifest ? manifestStyles(manifest) : []) {
    if (style.id === styleId) return style;
    const variant = style.variants?.find((v) => v.id === styleId);
    if (variant) return variant;
  }
  return undefined;
}

interface StyleCatalogState {
  categories: Category[];
  /** True while the catalogue and its pictures are being fetched, so Home can
   *  say more is on its way instead of a shelf that silently grows. */
  syncing: boolean;
  /** Which chip is selected in the scrolled header. Null is "All". */
  selectedCategoryId: string | null;

  hydrate(): Promise<void>;
  /** Makes a template's reference picture a real local file, fetching it now
   *  if the background download has not reached it. A template whose
   *  reference becomes the user's photo needs this: project import copies
   *  files and cannot read a link. Resolves once it is local, or gives up
   *  quietly (the bundled picture, if any, is still used). */
  ensureReference(styleId: string): Promise<void>;
  selectCategory(id: string | null): void;
  styleById(id: string): Style | undefined;
  /** The rows to render, honouring the chip selection. */
  visibleCategories(): Category[];
}

/** One copy per launch: the bundled references do not change while the app
 *  runs, and every extra run rebuilt every Category and Style object —
 *  re-rendering the whole Home gallery and every `styleById` subscriber. */
let hydrating: Promise<void> | null = null;

export const useStyleCatalogStore = create<StyleCatalogState>((set, get) => ({
  categories: withHeroes(bundledSeed(), bundledUri),
  syncing: false,
  selectedCategoryId: null,

  hydrate() {
    // Where the remote fetch lands. Until then the seed IS the catalogue,
    // so this deliberately does not clear `categories` first — a spinner
    // over content that is already correct would be a regression.
    hydrating ??= (async () => {
      const local = await downloadedHeroes();
      if (sharedSession) {
        set({ syncing: true });
        try {
          const publish = (categories: Category[]) => set({ categories });
          // "Loading…" ends with the cards; the large pictures follow quietly.
          armCatchUp(await syncRemoteCatalogue(publish, () => set({ syncing: false })), publish);
        } finally {
          set({ syncing: false });
        }
      }
      // Only when a uri actually moved: in an iOS release build the bundled
      // uri is already a file, and replacing identical objects would still
      // re-render (and re-fade) every card.
      const changed = Object.entries(local).some(([id, uri]) => get().styleById(id)?.heroUri !== uri);
      if (changed || remoteManifest) set({ categories: currentCategories(local) });
    })().catch(() => {
      hydrating = null; // a failed copy may be retried
    });
    return hydrating;
  },

  async ensureReference(styleId) {
    // The person opened (or is using) this template: its pictures go first.
    priorityActive += 1;
    try {
      if (!sharedSession) return;
      let style = findManifestStyle(remoteManifest, styleId);
      if (!style) return;
      const wanted = (m: ManifestStyle) => [m.assets.reference, ...(m.assets.examples ?? [])];
      const missing = () => wanted(style as ManifestStyle).filter((a) => !localFiles.has(localFileName(a)));
      if (missing().length === 0) return;
      const refresh = async (): Promise<boolean> => {
        const fresh = await fetchCatalogue();
        if (!fresh) return false;
        remoteManifest = fresh;
        const next = findManifestStyle(fresh, styleId);
        if (!next) return false;
        style = next;
        return true;
      };
      // Links that are missing (only the cached catalogue) or older than they
      // last: ask for fresh ones before using them.
      const stale = Date.now() - linksIssuedAt > LINK_MAX_AGE_MS;
      if ((stale || missing().some((a) => !a.url)) && !(await refresh())) return;
      const reference = (style as ManifestStyle).assets.reference;
      // The reference first: the screen is waiting on it. Examples after.
      if (!localFiles.has(localFileName(reference))) {
        try {
          if (!reference.url) return;
          await downloadAsset(reference.url, localFileName(reference));
        } catch {
          // Most likely an expired link: one fresh catalogue, one more try.
          if (!(await refresh())) return;
          const again = (style as ManifestStyle).assets.reference;
          if (!again.url) return;
          await downloadAsset(again.url, localFileName(again));
        }
        set({ categories: currentCategories() });
      }
      await Promise.all(
        missing().map((a) => (a.url ? downloadAsset(a.url, localFileName(a)).catch(() => undefined) : undefined))
      );
      set({ categories: currentCategories() });
    } catch {
      // The reference stays whatever it was.
    } finally {
      priorityActive -= 1;
    }
  },

  selectCategory(id) {
    set({ selectedCategoryId: id });
  },

  styleById(id) {
    return findStyle(get().categories, id);
  },

  visibleCategories() {
    const { categories, selectedCategoryId } = get();
    if (!selectedCategoryId) return categories;
    return categories.filter((c) => c.id === selectedCategoryId);
  },
}));

// Nothing else calls `hydrate` yet, and the references must be real files by
// the time anyone taps Generate — so start copying them as soon as the
// catalogue exists. Cheap: two small images, once per launch.
void useStyleCatalogStore.getState().hydrate();
