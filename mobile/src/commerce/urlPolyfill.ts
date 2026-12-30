// mobile/src/commerce/urlPolyfill.ts
//
// React Native's own `URL` lacks `host`, `hash` and a real `URLSearchParams`,
// which supabase-js and the email-link parser both need. The polyfill (and
// the ~150 KB it pulls in) replaces the global, so it used to load at launch
// via an import at the top of commerce/supabase.ts. Now it loads the first
// time something that needs it runs: a Supabase call, or an auth link.
let installed = false;

export function ensureUrlPolyfill(): void {
  if (installed) return;
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- deliberately lazy; see above
  require('react-native-url-polyfill/auto');
  installed = true;
}
