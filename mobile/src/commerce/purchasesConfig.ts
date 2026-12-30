// mobile/src/commerce/purchasesConfig.ts
//
// `GET /v1/purchases/config` — whether store billing is live, and which
// products it sells. Fixed for the life of a backend deploy, so it is asked
// once per launch and shared: the paywall, the buy and restore flows and the
// launch-time entitlement refresh all used to ask again, each time.
import { sharedSession } from '../ai/sessionInstance';

export interface PurchasesConfig {
  ready: boolean;
  products?: string[];
}

let pending: Promise<PurchasesConfig | null> | null = null;

export function purchasesConfig(): Promise<PurchasesConfig | null> {
  const session = sharedSession;
  if (!session) return Promise.resolve(null);
  pending ??= session
    .authenticatedFetch('/v1/purchases/config')
    .then(async (r) => (r.ok ? ((await r.json()) as PurchasesConfig) : null))
    .then((config) => {
      // A failure is not cached: the next caller asks again.
      if (!config) pending = null;
      return config;
    })
    .catch(() => {
      pending = null;
      return null;
    });
  return pending;
}
