// mobile/src/imaging/useDecodeBenchTrigger.ts
//
// Runs the decode benchmark on a deep link, in development only:
//
//     xcrun simctl openurl booted photopilot://bench
//
// A deep link rather than an EXPO_PUBLIC_ flag on purpose. Expo inlines those
// at bundle time, so gating on one means restarting Metro with a cleared
// cache to turn the benchmark on and again to turn it off — and the whole
// value of this measurement is running it repeatedly while changing the thing
// being measured. A link can be fired as many times as you like against a
// running app, and fast refresh picks up edits to the benchmark itself
// between runs.
//
// The `import()` is dynamic so the benchmark and its tier-generation code are
// not pulled into the module graph of a release build, where `__DEV__` makes
// this hook do nothing anyway.
// React Native's own Linking, not expo-linking: that package is not
// installed, and ADR-003 §C2 row 15 lands native modules in one deliberate
// rebuild rather than one at a time. Nothing here needs more than the URL.
import { useEffect } from 'react';
import { Linking } from 'react-native';

// Single-flight. Firing the link while the app is reloading queues the
// events, and every one of them lands at once when the bundle comes back —
// four concurrent benchmark runs, each holding its own full-resolution
// decodes, which both contaminates the timings and crashed the app outright.
let running = false;

function run(url: string | null): void {
  if (!url || !url.includes('bench')) return;
  if (running) {
    console.log('[BENCH] already running — ignoring');
    return;
  }
  running = true;
  console.log('[BENCH] starting — this takes ~30s, keep the app foregrounded');
  import('./decodeBench')
    .then(({ runDecodeBenchmark }) => runDecodeBenchmark())
    .then((report) => console.log(`[BENCH] results\n${report}\n[BENCH] done`))
    .catch((e) => console.log('[BENCH] failed', e))
    .finally(() => {
      running = false;
    });
}

export function useDecodeBenchTrigger(): void {
  useEffect(() => {
    if (!__DEV__) return;
    // A link that launched the app cold arrives through getInitialURL, not
    // the event — this covers both.
    Linking.getInitialURL().then(run);
    const sub = Linking.addEventListener('url', (e: { url: string }) => run(e.url));
    return () => sub.remove();
  }, []);
}
