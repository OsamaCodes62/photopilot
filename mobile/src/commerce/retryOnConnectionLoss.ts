// mobile/src/commerce/retryOnConnectionLoss.ts
//
// One retry for a request that died before any response came back.
//
// iOS keeps HTTP/3 connections pooled between requests. When the server has
// just closed one (Supabase's edge does, "keepalive limit reached"), the next
// POST that goes out on it fails with NSURLErrorNetworkConnectionLost (-1005),
// and CFNetwork does not retry it itself because a POST is not idempotent.
// React Native reports that as `TypeError: Network request failed` — which is
// what the first "Sign in" after a few idle minutes showed, while the second
// tap, on a fresh connection, worked.
//
// Only for calls where sending the same request twice is harmless: Supabase
// auth (a second token grant, a repeated sign-up that Supabase answers the
// same way) and the backend's sign-in exchange (resolve-or-create, bonus
// granted once server-side). Never wrap a call that spends credits.

/** A fetch that rejected without a response. RN's fetch rejects with a
 *  `TypeError` for every transport failure; an abort is a `DOMException`
 *  named `AbortError` and is deliberately not retried. */
export function isConnectionFailure(error: unknown): boolean {
  return error instanceof TypeError;
}

export async function retryOnceOnConnectionLoss<T>(attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (error) {
    if (!isConnectionFailure(error)) throw error;
    return attempt();
  }
}

/** `fetch` with the one retry — for supabase-js's `global.fetch`. */
export const fetchRetryingConnectionLoss: typeof fetch = (input, init) =>
  retryOnceOnConnectionLoss(() => fetch(input, init));
