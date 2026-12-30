import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchRetryingConnectionLoss } from './retryOnConnectionLoss';
import { ensureUrlPolyfill } from './urlPolyfill';

type Environment = 'production' | 'testing';

export function authEnvironment(): Environment {
  return process.env.EXPO_PUBLIC_APP_ENV === 'production' ? 'production' : 'testing';
}

function config() {
  return authEnvironment() === 'production'
    ? {
        url: process.env.EXPO_PUBLIC_SUPABASE_PRODUCTION_URL,
        key: process.env.EXPO_PUBLIC_SUPABASE_PRODUCTION_PUBLISHABLE_KEY,
      }
    : {
        url: process.env.EXPO_PUBLIC_SUPABASE_TESTING_URL,
        key: process.env.EXPO_PUBLIC_SUPABASE_TESTING_PUBLISHABLE_KEY,
      };
}

export function googleWebClientId(): string | undefined {
  return authEnvironment() === 'production'
    ? process.env.EXPO_PUBLIC_GOOGLE_PRODUCTION_WEB_CLIENT_ID ??
        process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID
    : process.env.EXPO_PUBLIC_GOOGLE_TESTING_WEB_CLIENT_ID ??
        process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
}

/** The iOS OAuth client id, which the Google SDK needs on iOS alongside the
 *  web one (without it `signIn` fails before showing anything). Derived from
 *  the reversed-client-id URL scheme app.config.js already requires, rather
 *  than a second variable that could disagree with it:
 *  `com.googleusercontent.apps.<id>` <-> `<id>.apps.googleusercontent.com`. */
export function googleIosClientId(): string | undefined {
  const scheme =
    authEnvironment() === 'production'
      ? process.env.EXPO_PUBLIC_GOOGLE_PRODUCTION_IOS_URL_SCHEME ??
        process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME
      : process.env.EXPO_PUBLIC_GOOGLE_TESTING_IOS_URL_SCHEME ??
        process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;
  const prefix = 'com.googleusercontent.apps.';
  if (!scheme?.startsWith(prefix)) return undefined;
  return `${scheme.slice(prefix.length)}.apps.googleusercontent.com`;
}

let client: SupabaseClient | null = null;

/** The public URL/key are deliberately environment-specific: test accounts
 * and sessions can never be accepted by the production Supabase project. */
export function supabase(): SupabaseClient {
  if (client) return client;
  const { url, key } = config();
  if (!url || !key) {
    throw new Error(`Supabase ${authEnvironment()} authentication is not configured.`);
  }
  // Loaded here, on the first call, rather than at import: supabase-js and
  // its auth, storage, realtime and postgrest clients are ~880 KB of JS that
  // an anonymous launch never needs, and this module is on the startup path
  // (App.tsx -> commerce/signIn.ts).
  ensureUrlPolyfill();
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- deliberately lazy; see above
  const { createClient } = require('@supabase/supabase-js') as typeof import('@supabase/supabase-js');
  client = createClient(url, key, {
    // A POST on a connection the server just closed fails once on iOS; see
    // commerce/retryOnConnectionLoss.ts.
    global: { fetch: fetchRetryingConnectionLoss },
    auth: {
      storage: AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      // Email links (confirmation, password reset) come back to the app as
      // `photopilot://auth/...?code=`, which `commerce/signIn.ts` exchanges.
      // The default implicit flow puts the session in a `#fragment` instead,
      // which nothing here reads — the link opened the app and did nothing.
      flowType: 'pkce',
    },
  });
  return client;
}
