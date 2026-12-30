// mobile/src/domain/templateDownloads.ts
//
// Fetching a template catalogue's pictures once each (plan/19). Pure: the file
// system and the network arrive as `deps`, so the ordering, the "never fetch
// what is already here" rule and the failure handling are tested without
// either. state/styleCatalogStore.ts supplies the real ones.
import { localFileName } from './catalogManifest';
import type { ManifestAsset } from './catalogManifest';

export interface DownloadDeps {
  /** The local file's uri when this file name is already on disk, else null. */
  existing(fileName: string): string | null;
  /** Fetches `url` into a file called `fileName` and returns its uri. Must not
   *  leave a half-written file under that name if it fails. */
  download(url: string, fileName: string): Promise<string>;
}

export interface SyncOptions {
  /** How many downloads run at once. */
  concurrency?: number;
  /** Called as each asset becomes available locally (already there or just
   *  fetched), so the screen can show it without waiting for the rest. */
  onFile?(asset: ManifestAsset, uri: string): void;
  /** Stop starting new downloads when this returns true. */
  cancelled?(): boolean;
  /** Tries per picture before it counts as failed (default 1, no retry). A
   *  slow or dropping connection fails a download that the next try, a moment
   *  later, completes. */
  attempts?: number;
  /** Waits (ms) before the 2nd, 3rd... try; the last entry repeats. */
  backoffMs?: number[];
  /** Replaceable so the waits cost nothing in tests. */
  wait?(ms: number): Promise<void>;
  /** Awaited before each download starts (not before the "already here"
   *  check): lets background work stand aside for something the person just
   *  asked for. */
  beforeEach?(): Promise<void>;
}

export interface SyncResult {
  /** Assets that are now local, whether fetched now or already there. */
  available: number;
  fetched: number;
  /** Assets that could not be fetched: no link, or the download failed. */
  failed: ManifestAsset[];
}

/** Makes every asset local, in the order given, `concurrency` at a time. An
 *  asset already on disk is not fetched; one with no `url` is a failure.
 *
 *  A failed attempt halves how many downloads run at once (never below one):
 *  on a weak link, four parallel downloads each get a quarter of it and all
 *  time out together, while one or two finish. */
export async function syncAssets(assets: ManifestAsset[], deps: DownloadDeps, options: SyncOptions = {}): Promise<SyncResult> {
  const limit = Math.max(1, options.concurrency ?? 4);
  const result: SyncResult = { available: 0, fetched: 0, failed: [] };
  const attempts = Math.max(1, options.attempts ?? 1);
  const backoff = options.backoffMs ?? [1_000, 3_000];
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let allowed = limit;
  let next = 0;

  const one = async (asset: ManifestAsset) => {
    const name = localFileName(asset);
    const have = deps.existing(name);
    if (have) {
      result.available += 1;
      options.onFile?.(asset, have);
      return;
    }
    if (!asset.url) {
      result.failed.push(asset);
      return;
    }
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await options.beforeEach?.();
        const uri = await deps.download(asset.url, name);
        result.available += 1;
        result.fetched += 1;
        options.onFile?.(asset, uri);
        return;
      } catch {
        allowed = Math.max(1, Math.ceil(allowed / 2));
        if (attempt === attempts || options.cancelled?.()) break;
        await wait(backoff[Math.min(attempt - 1, backoff.length - 1)] ?? 0);
      }
    }
    result.failed.push(asset);
  };

  const worker = async (index: number) => {
    while (next < assets.length) {
      if (options.cancelled?.()) return;
      // Workers beyond the current allowance retire; the rest carry on.
      if (index >= allowed) return;
      const asset = assets[next++];
      await one(asset);
    }
  };

  await Promise.all(Array.from({ length: Math.min(limit, assets.length) }, (_, i) => worker(i)));
  return result;
}

/** File names that should stay on disk for these assets; anything else in the
 *  folder belongs to a catalogue that is gone. */
export function keepNames(assets: ManifestAsset[]): Set<string> {
  return new Set(assets.map(localFileName));
}
