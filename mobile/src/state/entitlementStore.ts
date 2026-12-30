// mobile/src/state/entitlementStore.ts
//
// The backend owns real balances and purchase entitlements. Local development
// starts with one standard edit's worth of credit; HTTP mode starts at zero
// until GET /me reconciles it. Generation is gated here for timely UI feedback
// and again on the server. See plan/13-first-launch-credits-ads-purchases.md.
//
// `credits` is in CREDITS, exactly as the server reports them (GET /v1/me,
// `credits_remaining`). A standard edit costs `EDIT_CREDIT_COST.standard`
// credits. Balances are shown to the user in credits too — never divided into
// an edit count — so the app, the backend and the operations dashboard all
// show the same number.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { resolveAppEnvPreset } from '../ai/appEnv';
import { EDIT_CREDIT_COST, creditsText } from '../commerce/pricing';

interface EntitlementState {
  credits: number; // in credits; server reconciles in HTTP mode
  subscribed: boolean;
  plan: 'month' | 'year' | null;

  creditsLabel(): string;
  canGenerate(cost?: number): boolean;

  applyServerBalance(n: number): void; // called with every generation response
  applyServerEntitlement(credits: number, subscribed: boolean): void;
  optimisticDebit(cost?: number): void; // rendered immediately, reconciled from the response
  /** A credit the server is about to confirm (a watched ad), shown now and
   *  replaced by `applyServerBalance` when it does. */
  optimisticCredit(amount: number): void;
}

/** The last balance the server reported, so a launch draws the real number
 *  on its first frame instead of a placeholder that changes a moment later
 *  (the refresh now waits until after the first frame — App.tsx). Under
 *  `@photopilot/`, so the account wipe clears it. */
const CACHE_KEY = '@photopilot/last-entitlement';

/** Whether this build talks to a backend: the same resolution as
 *  ai/sessionInstance.ts's `resolveSharedApiUrl`, without importing the
 *  session (a store stays free of network modules). */
const hasBackend = Boolean(
  resolveAppEnvPreset(process.env.EXPO_PUBLIC_APP_ENV)?.apiUrl ?? process.env.EXPO_PUBLIC_API_URL
);
/** Set once the server has answered this launch: the cache must never
 *  overwrite a live answer that happened to arrive first. */
let serverAnswered = false;

function remember(credits: number, subscribed: boolean): void {
  serverAnswered = true;
  AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ credits, subscribed })).catch(() => undefined);
}

export const useEntitlementStore = create<EntitlementState>((set, get) => ({
  // The same resolution every request uses: the raw
  // EXPO_PUBLIC_API_URL alone missed a backend chosen by EXPO_PUBLIC_APP_ENV,
  // and such a build started on a local-mode "10 credits" it never had.
  credits: hasBackend ? 0 : EDIT_CREDIT_COST.standard,
  subscribed: false,
  plan: null,

  creditsLabel() {
    const { credits, subscribed } = get();
    const suffix = `${creditsText(credits)} left`;
    return subscribed ? `Pro · ${suffix}` : suffix;
  },

  canGenerate(cost = EDIT_CREDIT_COST.standard) {
    return get().credits >= cost;
  },

  applyServerBalance(n) {
    set({ credits: n });
    remember(n, get().subscribed);
  },

  applyServerEntitlement(credits, subscribed) {
    set({ credits, subscribed });
    remember(credits, subscribed);
  },

  optimisticDebit(cost = EDIT_CREDIT_COST.standard) {
    set({ credits: Math.max(0, get().credits - cost) });
  },

  optimisticCredit(amount) {
    set({ credits: get().credits + amount });
  },
}));

// The cached balance, as soon as storage answers — unless the server did
// first. Only in HTTP mode: local mode has no server balance to remember.
if (hasBackend) {
  AsyncStorage.getItem(CACHE_KEY)
    .then((raw) => {
      if (serverAnswered || !raw) return;
      const cached = JSON.parse(raw) as { credits?: unknown; subscribed?: unknown };
      if (typeof cached.credits === 'number') {
        useEntitlementStore.setState({ credits: cached.credits, subscribed: cached.subscribed === true });
      }
    })
    .catch(() => undefined);
}
