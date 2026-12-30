// mobile/src/ai/localFile.ts
//
// Getting a local image's bytes out of the phone before it is uploaded.
//
// What used to hang a template edit forever, with the Processing screen stuck
// on "Reading your photo" and nothing ever reaching the server:
//
//  A template's Reference photo is an image bundled inside the app. In an
//  Android RELEASE build its address is not a file. React Native resolves a
//  bundled image to a bare drawable resource name (`assets_templates_post_cull`,
//  no scheme at all) because the JS bundle is embedded in the APK, and
//  `expo-asset` then reports that image as already "downloaded", so the
//  catalogue's own copy-to-a-real-file step (`styleCatalogStore.hydrate`) skips
//  it. `fetch` cannot read a resource name and never answers. A debug build
//  serves the same image from Metro over http, so it worked in every test and
//  only broke in a store build. The photo being edited was fine because it
//  comes from the picker as a real file.
//
//  (The other embedded form, `file:///android_res/<name>`, which expo-updates
//  builds produce, fails the same way and is handled the same way.)
//
// `readableUri` copies such a resource into the cache with expo-asset's native
// copy, and `withTimeout` turns any read that still never finishes into the
// ordinary "timed out, try again" failure instead of an endless spinner.
import { Asset } from 'expo-asset';
import { createTimeoutError } from './errors';

/** The `file://` form an Android build gives a bundled image under expo-updates. */
const ANDROID_EMBEDDED = 'file:///android_res/';

/** A URI scheme (`file:`, `content:`, `https:` ...). A bundled Android resource
 *  name has none. */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Every bundled template image's type is `jpg` today; used only if the image
 *  cannot be matched to the catalogue. It names the cached copy, which is how
 *  the upload later learns the file is a JPEG. */
const FALLBACK_TYPE = 'jpg';

/** Generous for a local read plus a copy of a small bundled image; short enough
 *  that a stall is reported while the person is still looking at the screen. */
export const LOCAL_READ_TIMEOUT_MS = 20_000;

/** Bare resource name or `file:///android_res/…`: an address `fetch` cannot read. */
function isEmbeddedResource(uri: string): boolean {
  return uri.startsWith(ANDROID_EMBEDDED) || !HAS_SCHEME.test(uri);
}

/** The file type of a bundled template image, found by matching its address
 *  against the catalogue, so the cached copy keeps the right extension. */
function bundledType(uri: string): string | undefined {
  try {
    // Required lazily: this module is on the upload path of every edit and the
    // catalogue pulls in every template image.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const catalog = require('../assets/templates') as {
      TEMPLATE_REFERENCE_ASSETS: Record<string, number>;
      TEMPLATE_CARD_ASSETS: Record<string, number>;
      TEMPLATE_EXAMPLE_ASSETS: Record<string, number[]>;
    };
    const modules = [
      ...Object.values(catalog.TEMPLATE_REFERENCE_ASSETS),
      ...Object.values(catalog.TEMPLATE_CARD_ASSETS),
      ...Object.values(catalog.TEMPLATE_EXAMPLE_ASSETS).flat(),
    ];
    for (const mod of modules) {
      const asset = Asset.fromModule(mod);
      if (asset.uri === uri || asset.localUri === uri) return asset.type || undefined;
    }
  } catch {
    // No catalogue (a test, or a bundler without it): use the fallback.
  }
  return undefined;
}

/** An address `fetch` can actually read: a bundled Android resource is copied
 *  to a real file in the cache first; everything else is already readable. */
export async function readableUri(uri: string): Promise<string> {
  if (!isEmbeddedResource(uri)) return uri;
  // Built by hand rather than `Asset.fromModule(...)`: that one is flagged as
  // already downloaded on Android, so `downloadAsync()` returns without copying.
  const asset = new Asset({ name: '', type: bundledType(uri) ?? FALLBACK_TYPE, hash: null, uri });
  await asset.downloadAsync();
  return asset.localUri ?? uri;
}

/** Rejects with the retryable timeout failure if `work` has not settled in
 *  `ms`. The underlying work is not cancelled: a late result is ignored. */
export function withTimeout<T>(work: Promise<T>, ms: number = LOCAL_READ_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(createTimeoutError()), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
