// mobile/src/ai/playIntegrity.ts
//
// The real Android device attestation. The server (`backend/app/security/
// attest.py`, `_verify_play`) accepts a *classic* Play Integrity token whose
// nonce is exactly the one `GET /v1/auth/challenge` issued, decrypts it with
// the response keys downloaded from the Play Console, and requires the app to
// be Play-recognised on a device that meets device integrity.
//
// Why classic and not the standard API: standard tokens can only be decoded
// by Google's server, which is the path the backend deliberately does not use
// (one outbound call on every first launch). Expo's and PagoPA's integrity
// packages only expose the standard API, so this uses
// `react-native-google-play-integrity`, whose `requestIntegrityToken(nonce)`
// is the classic request.
//
// Returns null whenever a token cannot be had (iOS, Expo Go, a build without
// the native module, a device without Play services, a Play error). The caller
// then sends the old placeholder, which a backend with attestation off
// (testing) accepts and an enforcing one (production) rejects with 401: the
// right outcome, since no real attestation was possible. Nothing here throws.
import { Platform } from 'react-native';

/** The Google Cloud project linked to the app under Play Console -> Protected
 *  with Play -> Play Integrity API (`PhotoPilot RevenueCat`). A project number
 *  is public. Overridable for a different linked project. */
const CLOUD_PROJECT_NUMBER = process.env.EXPO_PUBLIC_PLAY_CLOUD_PROJECT_NUMBER || '000000000000';

interface PlayIntegrityModule {
  isPlayIntegrityAvailable(): Promise<boolean> | boolean;
  requestIntegrityToken(nonce: string, cloudProjectNumber?: string): Promise<string>;
}

function loadModule(): PlayIntegrityModule | null {
  try {
    // Required lazily so iOS, Expo Go and tests never load the native bridge.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('react-native-google-play-integrity') as { default?: PlayIntegrityModule };
    return mod.default ?? null;
  } catch {
    return null;
  }
}

export async function requestPlayIntegrityToken(nonce: string): Promise<string | null> {
  if (Platform.OS !== 'android' || !nonce) return null;
  const play = loadModule();
  if (!play) return null;
  try {
    if (!(await play.isPlayIntegrityAvailable())) return null;
    const token = await play.requestIntegrityToken(nonce, CLOUD_PROJECT_NUMBER);
    return typeof token === 'string' && token.length > 0 ? token : null;
  } catch (error) {
    // The failure is the useful part: it says why a real attestation was not
    // possible (no Play services, app not installed from Play, throttled).
    if (__DEV__) console.warn('[playIntegrity] token request failed', error);
    return null;
  }
}
