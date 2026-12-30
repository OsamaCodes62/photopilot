// mobile/src/ai/determinism.ts
//
// The golden-hour transform (goldenHour.ts) is a fixed recipe with no random
// input, so it is already byte-identical on every call. The mock provider's
// only source of variation across calls is timing — so that is the only
// thing that needs seeding. Seeding the delay from requestId keeps a retry
// of the same attempt waiting the same amount of time. See
// plan/05-milestone-1.md Step 14 and ADR-003 row 12.

/** FNV-1a, 32-bit. Deterministic and dependency-free — good enough for a
 *  non-cryptographic PRNG seed, not for anything security-sensitive. */
export function hashSeed(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32 — a tiny deterministic PRNG seeded from a 32-bit int. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** EXPO_PUBLIC_ is the only prefix Expo actually inlines into the client
 *  bundle — the M2 backend's own mock provider reads a server-side
 *  PHOTOPILOT_MOCK_SPEED env var instead; they cannot share one process.env
 *  key because they are two different runtimes. Defaults to 1.0 (device
 *  speed); CI sets this to 0.02. */
export function readMockSpeed(): number {
  const raw = process.env.EXPO_PUBLIC_MOCK_SPEED;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1.0;
}

/** uniform(1.5, 4.0) seconds, scaled by speed, seeded by requestId. */
export function mockDelayMs(requestId: string, speed: number = readMockSpeed()): number {
  const rand = mulberry32(hashSeed(requestId));
  const seconds = 1.5 + rand() * (4.0 - 1.5);
  return Math.round(seconds * 1000 * speed);
}
