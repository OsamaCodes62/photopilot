// mobile/src/ai/localResult.ts
//
// Where the local (no-backend) provider gets the image it "returns".
//
// Two modes, and the difference matters when you are testing the flow rather
// than the pixels:
//
//  - CANNED. Set EXPO_PUBLIC_LOCAL_RESULT_IMAGE to a file path, a file:// uri
//    or an http(s) url and every local generation resolves to that one image,
//    whatever was sent. This is the mode to use when you want the returned
//    image to be unmistakably NOT the input — a different photo entirely, so
//    that "did the new version actually replace the old one" is answerable at
//    a glance in the editor, the version rail, the history sheet and the
//    export, instead of being a judgement call about a filter's strength.
//    It is also the only way to exercise a result whose ASPECT differs from
//    the source, which is the case most likely to be handled wrongly.
//
//  - DERIVED (no env var set). Falls back to renderGoldenHour — the source
//    image with a warm grade applied. Zero-config, and the result is always
//    the right shape for the source, which is what you want when you are
//    testing layout rather than plumbing.
//
// A remote url is downloaded ONCE and reused: a canned result that re-fetched
// on every generation would put network latency into a provider whose whole
// purpose is to have none, and would stop working on a plane.
import { Directory, File, Paths } from 'expo-file-system';
import { loadSkiaImage } from '../processing/skiaFilters';
import { renderGoldenHour, type RenderedEdit } from './renderGoldenHour';

const CACHE_DIR = 'local-result';

export function localResultSetting(
  env: Record<string, string | undefined> = process.env
): string | null {
  const value = env['EXPO_PUBLIC_LOCAL_RESULT_IMAGE'];
  return value && value.trim() !== '' ? value.trim() : null;
}

function cacheDir(): Directory {
  const dir = new Directory(Paths.cache, CACHE_DIR);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** Resolved once per process. The cached File is reused across generations;
 *  the promise is cached too, so two generations started in the same tick
 *  download once rather than racing each other into the same destination. */
let cannedPromise: Promise<string> | null = null;

export function resetLocalResultCache(): void {
  cannedPromise = null;
}

function normaliseLocalUri(setting: string): string {
  if (setting.startsWith('file://') || setting.startsWith('/')) return setting;
  // A bare relative path is ambiguous on a device — there is no working
  // directory to resolve it against — so treat it as relative to Documents,
  // which is the one location a developer can actually push a file into.
  return new File(Paths.document, setting).uri;
}

async function resolveCanned(setting: string): Promise<string> {
  if (setting.startsWith('http://') || setting.startsWith('https://')) {
    const extension = setting.split('?')[0].endsWith('.png') ? 'png' : 'jpg';
    const dest = new File(cacheDir(), `canned.${extension}`);
    if (dest.exists) return dest.uri;
    const downloaded = await File.downloadFileAsync(setting, dest);
    return downloaded.uri;
  }
  const uri = normaliseLocalUri(setting);
  const file = new File(uri);
  if (!file.exists) {
    throw new Error(
      `EXPO_PUBLIC_LOCAL_RESULT_IMAGE points at ${uri}, which does not exist. ` +
        'Use an absolute path, a file:// uri, an http(s) url, or a path relative to the app documents directory.'
    );
  }
  return uri;
}

/** The local provider's "response body". Falls back to the derived render
 *  rather than failing the generation when a canned image is configured but
 *  unusable — a broken debug setting should not look like a broken app. */
export async function loadLocalResult(
  sourceUri: string,
  env: Record<string, string | undefined> = process.env
): Promise<RenderedEdit> {
  const setting = localResultSetting(env);
  if (setting === null) return renderGoldenHour(sourceUri);

  try {
    if (cannedPromise === null) cannedPromise = resolveCanned(setting);
    const uri = await cannedPromise;
    // The caller needs the real dimensions, not the source's — the whole
    // point of a canned result is that it may be a different shape, and
    // reporting the source's dimensions for it would quietly hand every
    // consumer (version metadata, derivatives, export) a wrong aspect.
    const image = await loadSkiaImage(uri);
    return { uri, width: image.width(), height: image.height() };
  } catch (error) {
    cannedPromise = null;
    console.warn(
      `[PhotoPilot] local result image unusable, falling back to the derived render: ${String(error)}`
    );
    return renderGoldenHour(sourceUri);
  }
}
