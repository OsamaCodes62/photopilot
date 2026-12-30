import AsyncStorage from '@react-native-async-storage/async-storage';
import { sharedSession } from '../ai/sessionInstance';
import { useEntitlementStore } from '../state/entitlementStore';
import { fetchMe } from './me';
import { purchasesConfig } from './purchasesConfig';

// The single shared `SessionManager` (ai/sessionInstance.ts) — a signed-in
// balance refresh must use the same identity as the sign-in that just
// happened, not a separately-cached anonymous one.
const session = sharedSession;

/** When the store was last reconciled, under an `@photopilot/` key so the
 *  account wipe clears it. */
const LAST_SYNC_KEY = '@photopilot/purchases-last-sync';
/** How stale the store reconciliation may get before a launch repeats it.
 *  Buying and restoring sync on their own, immediately; this only catches
 *  what changed outside the app — a renewal, a lapse, a refund — which the
 *  store itself reports on the scale of hours, not seconds. */
const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;

async function syncDue(): Promise<boolean> {
  try {
    const last = Number(await AsyncStorage.getItem(LAST_SYNC_KEY));
    return !Number.isFinite(last) || Date.now() - last > SYNC_INTERVAL_MS;
  } catch {
    return true;
  }
}

/** The balance, and — for a signed-in account, when it is due — the store
 *  reconciliation behind it.
 *
 *  An anonymous device never syncs: `POST /v1/purchases/sync` is signed-in
 *  only (backend `UserDep`), and asking anyway used to earn a 401 that the
 *  session read as an expired token — clearing a good one and re-attesting
 *  the device on every anonymous launch before falling back to `/v1/me`. */
export async function refreshEntitlement({ force = false }: { force?: boolean } = {}): Promise<void> {
  if (!session) return;
  const signedIn = Boolean(await session.getUserId());
  if (signedIn && (force || (await syncDue()))) {
    try {
      const config = await purchasesConfig();
      if (config?.ready) {
        const synced = await session.authenticatedFetch('/v1/purchases/sync', { method: 'POST' });
        if (synced.ok) {
          const data = await synced.json();
          useEntitlementStore.getState().applyServerEntitlement(data.credits, data.subscribed);
          await AsyncStorage.setItem(LAST_SYNC_KEY, String(Date.now())).catch(() => undefined);
          return;
        }
      }
    } catch {
      // The local ledger is still authoritative when the store is unreachable.
    }
  }
  const me = await fetchMe({ maxAgeMs: 5_000 });
  if (me) useEntitlementStore.getState().applyServerEntitlement(me.credits, me.subscribed);
}
