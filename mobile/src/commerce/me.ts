// mobile/src/commerce/me.ts
//
// The one reader of `GET /v1/me`. The balance pill, the profile, the store
// and sign-out all want the same response, and several of them ask for it
// within the same second — at launch, App.tsx's entitlement refresh and
// Home's account hydration each fetched it, in parallel, on their own. Here
// concurrent callers share one request, and a caller that can live with a
// recent answer (`maxAgeMs`) gets it without a round trip at all.
//
// The cache is keyed by nothing but time, so anything that changes WHO is
// asking — sign-in, sign-out, account deletion — must `invalidateMe()`:
// a response for the previous identity is never the right answer.
import { sharedSession } from '../ai/sessionInstance';

export interface MeResponse {
  device_id: string;
  user_id: string | null;
  credits: number;
  subscribed: boolean;
  profile?: {
    name?: string | null;
    email?: string | null;
    avatar_url?: string | null;
    avatar_id?: string | null;
  } | null;
}

let inflight: { id: number; promise: Promise<MeResponse | null> } | null = null;
let latest: { at: number; value: MeResponse } | null = null;
/** Bumped by `invalidateMe`, so a request that was already in flight when
 *  the identity changed neither repopulates the cache with the old answer
 *  nor returns it. */
let generation = 0;
let nextId = 0;

/** `null` when there is no backend in this build, or the server refused. */
export function fetchMe({ maxAgeMs = 0 }: { maxAgeMs?: number } = {}): Promise<MeResponse | null> {
  const session = sharedSession;
  if (!session) return Promise.resolve(null);
  if (latest && maxAgeMs > 0 && Date.now() - latest.at <= maxAgeMs) return Promise.resolve(latest.value);
  if (inflight) return inflight.promise;

  const started = generation;
  const id = ++nextId;
  const promise = (async () => {
    try {
      const response = await session.authenticatedFetch('/v1/me');
      if (!response.ok) return null;
      const value = (await response.json()) as MeResponse;
      // Asked as someone this device no longer is: neither cache it nor hand
      // it to the caller, which would apply the old account's balance, Pro
      // and profile after the switch. Every caller treats `null` as "nothing
      // to apply".
      if (started !== generation) return null;
      latest = { at: Date.now(), value };
      return value;
    } finally {
      // Only clear our own slot: an invalidation may have started a newer one.
      releaseSlot(id);
    }
  })();
  inflight = { id, promise };
  return promise;
}

function releaseSlot(id: number): void {
  if (inflight?.id === id) inflight = null;
}

export function invalidateMe(): void {
  generation += 1;
  latest = null;
  inflight = null;
}
