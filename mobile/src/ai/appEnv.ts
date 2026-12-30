// mobile/src/ai/appEnv.ts
//
// One switch for "which stack am I talking to", so testing the whole app
// against a real backend never means editing more than one line.
//
//   EXPO_PUBLIC_APP_ENV=local
//       -> a backend YOU run (`cd backend && uvicorn app.main:app`), reading
//          backend/.env: PHOTOPILOT_PROVIDER=mock (no Gemini call, no cost,
//          deterministic), a local Postgres (compose.dev.yml), local
//          filesystem storage. Nothing here starts that server — it has to
//          already be running, the same way it did before this file existed.
//   EXPO_PUBLIC_APP_ENV=testing
//       -> the isolated Railway testing service: real Supabase, R2 and Gemini,
//          but device attestation is deliberately disabled while store review
//          is in progress and backend spend is capped independently.
//   EXPO_PUBLIC_APP_ENV=production
//       -> the deployed Railway service, which is backend/.env.production's
//          values for real: Supabase, Cloudflare R2, real Gemini, real cost.
//
// Either value fully decides the backend url AND forces a real network call
// — it overrides EXPO_PUBLIC_AI_PROVIDER/EXPO_PUBLIC_API_URL rather than
// combining with them, so there is exactly one variable to change, not two
// kept in sync by hand. Leave EXPO_PUBLIC_APP_ENV unset to fall back to the
// pre-existing raw knobs in service.ts — the fully offline on-device mock
// (EXPO_PUBLIC_AI_PROVIDER=local, no backend process at all) is still there
// and still the fastest loop for pure UI work; this file only adds the two
// presets, it does not remove anything.
//
// The local URL is platform-aware because "localhost" does not mean the same
// host on every target: the iOS Simulator and web share the Mac's loopback
// directly, but the Android emulator's own loopback is the emulated device,
// not the Mac — 10.0.2.2 is the emulator's standing alias back to the host.
// Neither guess reaches a physical device on wifi; EXPO_PUBLIC_LOCAL_API_URL
// overrides the guess for that case (see .env.example).
import { Platform } from 'react-native';

export type AppEnv = 'local' | 'testing' | 'production';

const DEFAULT_LOCAL_PORT = 8000; // backend/Dockerfile EXPOSE, DEPLOYMENT.md's default $PORT.

const PRODUCTION_API_URL = 'https://api.example.com';
const TESTING_API_URL = 'https://api-testing.example.com';

function defaultLocalApiUrl(): string {
  const host = Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
  return `http://${host}:${DEFAULT_LOCAL_PORT}`;
}

/** `null` means "no preset selected" — the caller should fall back to its own
 *  raw EXPO_PUBLIC_AI_PROVIDER / EXPO_PUBLIC_API_URL handling untouched.
 *
 *  `overrides` exists for tests. `babel-preset-expo` inlines every
 *  `process.env.EXPO_PUBLIC_*` read in a source module to a literal at
 *  transform time — correct for the shipped bundle (that is what "inline"
 *  means), but it also means a test mutating `process.env` at runtime is
 *  invisible to a read living inside this file; only a read inside the test
 *  file itself sees it. `createAiEditService` in service.ts already solves
 *  this the same way, with its own `options` parameter — this is that same
 *  seam for the two override variables. */
export function resolveAppEnvPreset(
  appEnv: string | undefined,
  overrides?: { localApiUrl?: string; testingApiUrl?: string; productionApiUrl?: string },
): { apiUrl: string } | null {
  if (appEnv === 'local') {
    const override = overrides?.localApiUrl ?? process.env.EXPO_PUBLIC_LOCAL_API_URL;
    return { apiUrl: override || defaultLocalApiUrl() };
  }
  if (appEnv === 'testing') {
    const override = overrides?.testingApiUrl ?? process.env.EXPO_PUBLIC_TESTING_API_URL;
    return { apiUrl: override || TESTING_API_URL };
  }
  if (appEnv === 'production') {
    const override = overrides?.productionApiUrl ?? process.env.EXPO_PUBLIC_PRODUCTION_API_URL;
    return { apiUrl: override || PRODUCTION_API_URL };
  }
  return null;
}
