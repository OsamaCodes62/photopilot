// mobile/src/ai/trafficCapture.ts
//
// Writes, to disk, exactly what the app sent to the edit provider and exactly
// what came back — the image bytes on both sides included. This exists so the
// generate flow can be inspected end to end without a proxy and without a
// backend: run the app against the local provider, do a generation, then read
// the run directory and see the prompt, the mask, the outgoing pixels, every
// stage transition with its timestamp, and the returned pixels.
//
// Deliberately provider-AGNOSTIC. It is applied in service.ts as a decorator
// around whichever AiEditService was selected (local, mock or HTTP), so the
// local runs you debug against and the production runs you diagnose later
// produce the same artifacts in the same shape. Capturing inside one provider
// would have meant the thing you tested was not the thing that shipped.
//
// NOT a logger. Nothing here is written to the console except the run
// directory path (once per run, so it can be copied out of the Metro output);
// the artifacts are files, because the interesting half of this data is image
// bytes and a log line cannot hold those.
import { Directory, File, Paths } from 'expo-file-system';
import type { EditOutcome, EditRequest } from './types';

/** Everything lands under Documents/, not cache/ — the OS purges cache under
 *  pressure, and a capture that vanished before it could be read would be
 *  worse than no capture at all. On the simulator this resolves inside the
 *  app container; `xcrun simctl get_app_container <udid> <bundle id> data`
 *  prints the host path. The run directory is logged on every run too. */
const CAPTURE_DIR_NAME = 'photopilot-debug';
const INDEX_FILE = 'index.jsonl';

/** Capture is on by default in development and off by default in a release
 *  build — it writes full-size image pairs per generation, which is a debug
 *  tool's disk budget, not a shipped app's. Either default can be overridden
 *  explicitly, because diagnosing a production-only problem is exactly when
 *  you want it and exactly when `__DEV__` is false. */
export function captureEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const flag = env['EXPO_PUBLIC_CAPTURE_TRAFFIC'];
  if (flag !== undefined && flag !== '') return flag === '1' || flag.toLowerCase() === 'true';
  return typeof __DEV__ !== 'undefined' && __DEV__;
}

function captureRoot(): Directory {
  const dir = new Directory(Paths.document, CAPTURE_DIR_NAME);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** Sortable, filename-safe, and readable at a glance in a directory listing:
 *  2026-09-13T19-42-07-881Z. Not the raw ISO string — ':' is legal on iOS but
 *  a minefield the moment a run directory is copied to another filesystem or
 *  handed to a shell. */
export function runDirName(startedAt: number, editId: string): string {
  const stamp = new Date(startedAt).toISOString().replace(/[:.]/g, '-');
  return `${stamp}__${editId.slice(0, 8)}`;
}

function extensionFor(mimeType: string): string {
  return mimeType === 'image/png' ? 'png' : 'jpg';
}

/** `imageUrl` is a local file for the local and mock providers and a signed
 *  https URL for the HTTP one. Both are captured; the remote one is fetched
 *  here rather than assumed already-downloaded, because whether it has been
 *  is the provider's business and this module has no business knowing. */
async function copyImageInto(sourceUri: string, destination: File): Promise<number | null> {
  if (sourceUri.startsWith('http://') || sourceUri.startsWith('https://')) {
    const downloaded = await File.downloadFileAsync(sourceUri, destination);
    return downloaded.size ?? null;
  }
  const source = new File(sourceUri);
  if (!source.exists) return null;
  source.copy(destination);
  return destination.size ?? null;
}

function writeJson(dir: Directory, name: string, value: unknown): void {
  const file = new File(dir, name);
  if (file.exists) file.delete();
  file.create();
  file.write(JSON.stringify(value, null, 2));
}

export interface RunCapture {
  /** Absolute uri of this run's directory — logged, and returned so a caller
   *  (or a test) can assert on it without re-deriving the name. */
  readonly dir: string;
  stage(event: string, detail?: Record<string, unknown>): void;
  succeed(outcome: EditOutcome): Promise<void>;
  fail(error: unknown): void;
}

/** A capture that does nothing, returned when capture is disabled. Keeps the
 *  decorator in service.ts branch-free: it always has a RunCapture. */
const NO_CAPTURE: RunCapture = {
  dir: '',
  stage: () => undefined,
  succeed: async () => undefined,
  fail: () => undefined,
};

export function noopCapture(): RunCapture {
  return NO_CAPTURE;
}

/** Opens a run directory and writes the request side of it immediately — the
 *  outgoing image included, copied at submit time rather than referenced,
 *  because the version file it points at is immutable but the capture should
 *  survive the project being deleted. */
export async function beginRunCapture(
  req: EditRequest,
  meta: { provider: string; endpoint: string | null; startedAt?: number }
): Promise<RunCapture> {
  const startedAt = meta.startedAt ?? Date.now();
  const root = captureRoot();
  const dir = new Directory(root, runDirName(startedAt, req.idempotencyKey));
  if (!dir.exists) dir.create({ intermediates: true });

  const timeline: { atMs: number; event: string; detail?: Record<string, unknown> }[] = [
    { atMs: 0, event: 'submit' },
  ];

  const requestImage = new File(dir, `request-image.${extensionFor(req.sourceMimeType)}`);
  const requestBytes = await copyImageInto(req.imageUri, requestImage).catch(() => null);

  writeJson(dir, 'request.json', {
    provider: meta.provider,
    endpoint: meta.endpoint,
    startedAt: new Date(startedAt).toISOString(),
    // The request as the provider receives it, minus nothing. `imageUri` is
    // kept alongside the copied bytes so a capture can be traced back to the
    // version file it came from.
    request: {
      projectId: req.projectId,
      sourceVersionId: req.sourceVersionId,
      imageUri: req.imageUri,
      prompt: req.prompt,
      hasMask: req.mask !== null,
      idempotencyKey: req.idempotencyKey,
      projectRemoteId: req.projectRemoteId,
      sourceVersionRemoteId: req.sourceVersionRemoteId,
      sourceMimeType: req.sourceMimeType,
      sourceWidth: req.sourceWidth,
      sourceHeight: req.sourceHeight,
    },
    requestImage: { file: requestImage.uri, bytes: requestBytes },
  });

  // Separate file, not folded into request.json: a mask is an unbounded list
  // of stroke points and inlining it would bury the six fields above it that
  // you actually read first.
  if (req.mask !== null) writeJson(dir, 'request-mask.json', req.mask);

  const flushTimeline = () => writeJson(dir, 'timeline.json', timeline);
  flushTimeline();

  console.log(`[PhotoPilot] capturing generation traffic to ${dir.uri}`);

  const capture: RunCapture = {
    dir: dir.uri,
    stage(event, detail) {
      timeline.push({ atMs: Date.now() - startedAt, event, ...(detail ? { detail } : {}) });
      flushTimeline();
    },
    async succeed(outcome) {
      timeline.push({ atMs: Date.now() - startedAt, event: 'result' });
      flushTimeline();
      const responseImage = new File(dir, 'response-image.jpg');
      const responseBytes = await copyImageInto(outcome.imageUrl, responseImage).catch(() => null);
      writeJson(dir, 'response.json', {
        finishedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        outcome: {
          versionId: outcome.versionId,
          imageUrl: outcome.imageUrl,
          width: outcome.width,
          height: outcome.height,
          bytes: outcome.bytes,
          creditsRemaining: outcome.creditsRemaining,
          versionRemoteId: outcome.versionRemoteId,
        },
        responseImage: { file: responseImage.uri, bytes: responseBytes },
      });
      appendIndex(root, {
        dir: dir.uri,
        startedAt: new Date(startedAt).toISOString(),
        provider: meta.provider,
        prompt: req.prompt,
        outcome: 'succeeded',
        elapsedMs: Date.now() - startedAt,
      });
    },
    fail(error) {
      timeline.push({ atMs: Date.now() - startedAt, event: 'error' });
      flushTimeline();
      const failure = error as { kind?: string; message?: string; creditConsumed?: boolean; retryable?: boolean };
      writeJson(dir, 'error.json', {
        failedAt: new Date().toISOString(),
        elapsedMs: Date.now() - startedAt,
        kind: failure?.kind ?? null,
        message: failure?.message ?? String(error),
        creditConsumed: failure?.creditConsumed ?? null,
        retryable: failure?.retryable ?? null,
      });
      appendIndex(root, {
        dir: dir.uri,
        startedAt: new Date(startedAt).toISOString(),
        provider: meta.provider,
        prompt: req.prompt,
        outcome: 'failed',
        elapsedMs: Date.now() - startedAt,
      });
    },
  };
  return capture;
}

/** One line per run at the capture root, so the newest run is findable
 *  without stat-ing every directory. Appended, never rewritten. */
function appendIndex(root: Directory, entry: Record<string, unknown>): void {
  const index = new File(root, INDEX_FILE);
  if (!index.exists) index.create();
  const existing = index.size && index.size > 0 ? index.textSync() : '';
  index.write(`${existing}${JSON.stringify(entry)}\n`);
}
