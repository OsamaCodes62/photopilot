// mobile/src/ai/service.ts
//
// The one instance of AiEditService the app talks to. A module-level
// singleton because it owns no UI-observable state of its own —
// generationStore.ts is the observable state; this is the service
// screens/ProcessingScreen.tsx submits requests to.
// Selects HttpAiEditService or the on-device local provider from
// EXPO_PUBLIC_APP_ENV / EXPO_PUBLIC_API_URL / EXPO_PUBLIC_AI_PROVIDER. See
// plan/06-milestone-2-backend.md §10.1-§10.3.
//
//   EXPO_PUBLIC_APP_ENV=local | testing | production   (see appEnv.ts)
//       The one-variable switch: `local` calls a backend you run yourself
//       (mock Gemini, local Postgres), `testing` calls the isolated test stack,
//       and `production` calls the live Railway service. Checked first and, when
//       set, wins outright — it overrides the two raw knobs below rather than
//       combining with them.
//   EXPO_PUBLIC_AI_PROVIDER=local   (or `mock`, the older spelling)
//       No network. mockService.ts runs the enqueue/poll/result round trip
//       on-device and returns EXPO_PUBLIC_LOCAL_RESULT_IMAGE if one is set,
//       otherwise a warm-graded render of the source (localResult.ts).
//       Development builds only — see the guard below.
//   EXPO_PUBLIC_API_URL=https://...
//       A real backend at a URL you name directly, with real keys held
//       server-side. Anything else unset. This is what EXPO_PUBLIC_APP_ENV
//       drives under the hood — set it by hand instead when neither preset
//       fits (a staging server, a tunnelled device, etc).
//
// Either way, when EXPO_PUBLIC_CAPTURE_TRAFFIC allows it (on by default in
// development) the selected provider is wrapped so every generation writes
// its request, its outgoing image, its stage timeline, its response and its
// incoming image to disk. See trafficCapture.ts.
//
// **The mock is unreachable in a release build, deliberately.** It used to be
// the fallback whenever EXPO_PUBLIC_API_URL was unset — and no eas.json profile
// sets that variable, so a production build shipped an app that fabricated
// golden-hour edits on-device, debited nothing, called no server, and looked
// entirely correct while doing it. That is the same failure the backend spends
// two independent guards preventing (Settings._production_is_real refuses to
// boot, and providers/registry.py refuses again): serving fake results that
// nothing distinguishes from real ones. The client had none, so this is the
// third guard, on the side of the wire that ships to a store.
import type { AiEditService, EditJob, EditOutcome, EditRequest } from './types';
import { createMockAiEditService } from './mockService';
import { HttpAiEditService } from './httpProvider';
import { AiServiceError } from './errors';
import { withTrafficCapture } from './capturingService';
import { captureEnabled } from './trafficCapture';
import { resolveAppEnvPreset } from './appEnv';

/** A service that refuses every request instead of faking one.
 *
 *  Returned only when a release build has no API URL — a misconfiguration that
 *  must never reach a user, and which fails loudly here rather than silently
 *  succeeding. It is not a crash: everything PhotoPilot does on-device (import,
 *  adjust, crop, rotate, browse, save) is never gated (07 §3.3), so the app
 *  still opens and still works. Only generation, which genuinely cannot happen,
 *  reports that it cannot happen. */
function createUnconfiguredAiEditService(): AiEditService {
  // `async` so the refusal arrives as a rejected promise rather than a
  // synchronous throw: every method here returns `Promise<T>`, and a caller
  // that does `.catch()` without `await` would otherwise miss it entirely.
  const refuse = async (): Promise<never> => {
    throw new AiServiceError({
      kind: 'server',
      message: "This app can't reach PhotoPilot right now.",
      creditConsumed: false,
      retryable: false,
    });
  };
  return {
    submit: refuse,
    poll: refuse,
    result: refuse,
    cancel: async () => undefined,
  };
}

export function createAiEditService(options?: {
  apiUrl?: string;
  provider?: string;
  /** Overrides the `__DEV__` check. Exists so the release-build behaviour is
   *  testable — Jest runs with `__DEV__` true, so without this the guard could
   *  only ever be exercised in the configuration it does not apply to. */
  isDevBuild?: boolean;
  /** Test seam for EXPO_PUBLIC_APP_ENV, same reason `apiUrl`/`provider` above
   *  are: babel-preset-expo inlines a source module's own `process.env.EXPO_
   *  PUBLIC_*` reads to a build-time literal, so a test mutating `process.env`
   *  after this module has loaded is invisible here — it has to come in as an
   *  argument instead. */
  appEnv?: string;
}): AiEditService {
  // The one-variable switch. Resolved before the raw knobs, and when it
  // resolves it wins outright: `provider` is forced to `undefined` rather
  // than left at whatever EXPO_PUBLIC_AI_PROVIDER still says, so a stale
  // `local`/`mock` left over in .env from before this preset was adopted
  // cannot silently keep the app on the on-device mock.
  const appEnvPreset = resolveAppEnvPreset(
    options?.appEnv ?? process.env['EXPO_PUBLIC_APP_ENV'] ?? process.env.EXPO_PUBLIC_APP_ENV,
  );
  const apiUrl =
    options?.apiUrl ??
    appEnvPreset?.apiUrl ??
    process.env['EXPO_PUBLIC_API_URL'] ??
    process.env.EXPO_PUBLIC_API_URL;
  const provider =
    options?.provider ??
    (appEnvPreset
      ? undefined
      : process.env['EXPO_PUBLIC_AI_PROVIDER'] ?? process.env.EXPO_PUBLIC_AI_PROVIDER);
  const isDevBuild = options?.isDevBuild ?? (typeof __DEV__ !== 'undefined' && __DEV__);

  // Capture wraps whichever provider is chosen, so a local run and a
  // production run leave the same artifacts in the same shape — see
  // trafficCapture.ts. Off by default in a release build.
  const capture = (service: AiEditService, providerName: string, endpoint: string | null) =>
    captureEnabled() ? withTrafficCapture(service, { provider: providerName, endpoint }) : service;

  if (apiUrl && provider !== 'mock' && provider !== 'local') {
    return capture(new HttpAiEditService(apiUrl), 'http', apiUrl);
  }

  if (!isDevBuild) {
    // `provider === 'mock'` is honoured in development and ignored here for
    // the same reason: in a release build there is no configuration under
    // which serving invented edits is the right answer.
    console.error(
      '[PhotoPilot] EXPO_PUBLIC_API_URL is not set in a release build. ' +
        'Generation is disabled — the on-device mock is never used outside ' +
        'development. Set the API URL in the eas.json build profile.',
    );
    return createUnconfiguredAiEditService();
  }

  return capture(createMockAiEditService(), 'local', null);
}

/** The backend the app generates against, or null when it generates on
 *  device (the development mock) or not at all. Same resolution as
 *  `createAiEditService` above — platform/connectivity.ts probes this
 *  server's /health to decide whether generating is possible. */
export function configuredApiUrl(): string | null {
  const appEnvPreset = resolveAppEnvPreset(process.env['EXPO_PUBLIC_APP_ENV'] ?? process.env.EXPO_PUBLIC_APP_ENV);
  const apiUrl = appEnvPreset?.apiUrl ?? process.env['EXPO_PUBLIC_API_URL'] ?? process.env.EXPO_PUBLIC_API_URL;
  const provider = appEnvPreset
    ? undefined
    : process.env['EXPO_PUBLIC_AI_PROVIDER'] ?? process.env.EXPO_PUBLIC_AI_PROVIDER;
  if (!apiUrl || provider === 'mock' || provider === 'local') return null;
  return apiUrl.replace(/\/+$/, '');
}

let activeService: AiEditService = createAiEditService();

export function setAiEditService(service: AiEditService): void {
  activeService = service;
}

export function resetAiEditService(): void {
  activeService = createAiEditService();
}

export const aiEditService: AiEditService = {
  submit(req: EditRequest, signal: AbortSignal): Promise<EditJob> {
    return activeService.submit(req, signal);
  },
  poll(editId: string, signal: AbortSignal): Promise<EditJob> {
    return activeService.poll(editId, signal);
  },
  result(editId: string, signal: AbortSignal): Promise<EditOutcome> {
    return activeService.result(editId, signal);
  },
  cancel(editId: string): Promise<void> {
    return activeService.cancel(editId);
  },
};
