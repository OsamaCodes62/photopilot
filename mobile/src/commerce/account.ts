// mobile/src/commerce/account.ts
//
// plan/07 §5.3 steps 5-7: DELETE /v1/me, then the local wipe, then a signed-out
// Home. The confirmation UI is screens/DeleteAccountScreen.tsx; this module
// does no asking and must never be called without it.
//
// Two contracts from the backend (app/routers/me.py's docstring), both of
// which are invisible from the status code alone:
//
//   * A retry after a successful delete returns **401**, not 204 — the bearer
//     token still verifies for the rest of its ~15 minutes, but the device it
//     names is gone. 401 therefore means "already deleted": continue the wipe
//     rather than reporting a failure at the one point in the app where a
//     false failure message is most alarming.
//   * The server deletes on the FIRST call. There is no confirmation step on
//     the wire, no soft delete and no grace period.
//
// Ordering is deliberate: server first, device second. The reverse would risk
// wiping the device and then failing the network call, stranding a paid
// balance on an account the user can no longer reach or even see.
import { sharedSession, sharedSessionApiUrl } from '../ai/sessionInstance';
import { wipeLocalAccountData } from '../persistence/accountWipe';
import { forgetDeletedAccount } from './signIn';
import type { WipeResult } from '../persistence/accountWipe';
import { useEntitlementStore } from '../state/entitlementStore';

// The single shared `SessionManager` (ai/sessionInstance.ts) — see its
// module comment for why a per-module instance is a correctness bug, not
// just duplication.
const apiUrl = sharedSessionApiUrl;
const session = sharedSession;

export interface DeleteAccountResult extends WipeResult {
  /** False when there was no server account to delete — either the app is
   *  running without an API (local prototype mode), or the server had already
   *  erased this device. The local wipe still runs in both cases. */
  serverDeleted: boolean;
}

/** Irreversible. Erases the account on the server and every trace of it on
 *  this device.
 *
 *  Throws only when the SERVER delete failed in a way that leaves the account
 *  intact — a network error, or a 5xx. In that case nothing local has been
 *  touched yet and the caller can offer a retry that is actually meaningful.
 *  Once the server has accepted, this resolves even if parts of the local wipe
 *  failed; `failures` names them, because by then a retry of the whole flow is
 *  no longer possible (the account is gone) and the honest thing is to report
 *  what is left behind. */
export async function deleteAccount(): Promise<DeleteAccountResult> {
  let serverDeleted = false;

  if (session) {
    // authenticatedFetch transparently re-auths one 401 before returning. That
    // retry re-attests as a NEW device — which is harmless here (the original
    // account is already erased by the first call) but means a 401 can arrive
    // as either the response or, after the retry, a 404/401 again. Every one
    // of those shapes means the same thing: nothing left to delete.
    const response = await session.authenticatedFetch('/v1/me', { method: 'DELETE' });
    if (response.status === 204 || response.status === 200) {
      serverDeleted = true;
    } else if (response.status === 401 || response.status === 404) {
      serverDeleted = false; // already gone — fall through to the local wipe
    } else {
      throw new Error('Your account could not be deleted right now. Please try again.');
    }
  }

  const wipe = await wipeLocalAccountData();

  // The credential goes last, and only after the server call has resolved:
  // clearing it earlier would make the DELETE above unauthenticated.
  if (session) {
    try {
      await session.wipeSession();
    } catch {
      wipe.failures.push('sign-in credentials');
    }
  }
  // The Supabase and Google sessions, the account UI and RevenueCat's
  // identity: all still name the account the server just erased.
  await forgetDeletedAccount().catch(() => undefined);

  // Back to a first-launch balance. In HTTP mode that is zero until a new
  // device attests; the store's own initialiser encodes the same rule, but it
  // only runs at import, and this app is not restarting.
  useEntitlementStore.getState().applyServerEntitlement(apiUrl ? 0 : 1, false);

  return { ...wipe, serverDeleted };
}
