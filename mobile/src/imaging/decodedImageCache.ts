// mobile/src/imaging/decodedImageCache.ts
//
// A small LRU of decoded SkImages, keyed by file uri.
//
// The problem it solves is the version rail. Skia's useImage decodes on every
// mount and on every source change, and a full-size version takes 200-270ms
// to come back — measured off a screen recording of taps on the rail, where
// the photo updated that long after the tap every time. Holding the previous
// frame (useStickyImage) stopped that showing as a BLACK gap, but it could
// not make it fast: a quarter second of the wrong photo still reads as lag,
// which is exactly how it was reported.
//
// A cache fixes the case that actually matters. Comparing versions means
// going BACK to ones you have already looked at, and a hit here is
// synchronous — the image is returned during the same render as the tap, so
// there is no gap of any kind, not a black one and not a stale one. Only the
// first visit to a version pays the decode.
//
// Bounded, because a decoded image is roughly width*height*4 bytes (~4.8MB
// for a 900x1350 photo) and a project's version count is not. CAPACITY is
// chosen to comfortably hold a project's recent versions plus its original,
// which is the working set anyone actually steps through.
import { loadSkiaImage } from '../processing/skiaFilters';
import type { SkImage } from '@shopify/react-native-skia';

const CAPACITY = 6;

/** Insertion-ordered, so the first key is the least recently used. A `get`
 *  re-inserts to move the entry to the end. */
const cache = new Map<string, SkImage>();
/** In-flight decodes, so two callers asking for the same uri in the same
 *  frame (the before/after pair on the result screen, say) share one decode
 *  instead of racing two. */
const inFlight = new Map<string, Promise<SkImage | null>>();

export function getCachedImage(uri: string): SkImage | null {
  const hit = cache.get(uri);
  if (!hit) return null;
  cache.delete(uri);
  cache.set(uri, hit);
  return hit;
}

function put(uri: string, image: SkImage): void {
  cache.delete(uri);
  cache.set(uri, image);
  while (cache.size > CAPACITY) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Decodes and caches, or returns the cached image. Never rejects: a failed
 *  decode resolves null and is not cached, so a transient failure (a file
 *  still being written) is retried on the next ask rather than remembered. */
export function decodeImage(uri: string): Promise<SkImage | null> {
  const hit = getCachedImage(uri);
  if (hit) return Promise.resolve(hit);

  const existing = inFlight.get(uri);
  if (existing) return existing;

  const work = loadSkiaImage(uri)
    .then((image) => {
      if (image) put(uri, image);
      return image ?? null;
    })
    .catch(() => null)
    .finally(() => {
      inFlight.delete(uri);
    });
  inFlight.set(uri, work);
  return work;
}

/** The warm queue, in priority order. Module-level rather than a parameter
 *  because the ORDER is the whole value here and it changes: every rail tap
 *  moves which version the user is one tap away from. */
let warmQueue: string[] = [];
let warmActive = false;
let warmPromise: Promise<void> = Promise.resolve();

/** Decode ahead of time, for images the user is one tap away from asking
 *  for. `uris` is a priority order, nearest-first — see the caller.
 *
 *  Sequential on purpose: a burst of parallel full-size decodes competes
 *  with the one the user is actually waiting for.
 *
 *  A second call REPLACES the queue rather than appending to it or starting
 *  a second loop. The newer call knows something the older one didn't —
 *  where the user is now — and anything from the old queue that still
 *  matters is in the new one. Without this, warming in fixed version order
 *  meant tapping a late version right after mount put its decode behind
 *  every earlier version's. */
export function warmImages(uris: string[]): Promise<void> {
  warmQueue = uris.filter((uri) => !getCachedImage(uri));
  if (warmActive) return warmPromise;
  warmPromise = drainWarmQueue();
  return warmPromise;
}

async function drainWarmQueue(): Promise<void> {
  // Set before the first await, so a warmImages call made in the same tick
  // sees a loop already running.
  warmActive = true;
  try {
    while (warmQueue.length > 0) {
      const uri = warmQueue.shift() as string;
      if (getCachedImage(uri)) continue;
      await decodeImage(uri);
    }
  } finally {
    warmActive = false;
  }
}

/** Tests only — the cache is process-wide by design. */
export function clearDecodedImageCache(): void {
  cache.clear();
  inFlight.clear();
  warmQueue = [];
}

export function decodedImageCacheSize(): number {
  return cache.size;
}
