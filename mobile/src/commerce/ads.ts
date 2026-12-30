import { Platform } from 'react-native';
import { sharedSession, sharedSessionApiUrl } from '../ai/sessionInstance';
import { useEntitlementStore } from '../state/entitlementStore';
import { AD_REWARD_GRANT_CREDITS } from './pricing';
import { useAccountStore } from './signIn';

export type AdPurpose = 'generate' | 'download';

/** Paid ads used against the server's caps (`/v1/ads/progress`). The server
 *  enforces them on Google's signed callback; these numbers only decide what
 *  the Earn credits screen offers. */
export interface AdUsage {
  adsToday: number;
  adsThisWeek: number;
  dailyCap: number;
  weeklyCap: number;
  /** What one ad pays, so the payout can change without an app release. */
  grantCredits: number;
}

/** The server's verdict on one watched `'generate'` ad. */
export interface AdSettlement {
  /** Google's callback reached the server within the wait. */
  confirmed: boolean;
  /** Usage against the caps, when the server reports it. */
  usage: AdUsage | null;
}

export interface AdResult {
  completed: boolean;
  credits: number;
  /** `'generate'` only: resolves once the server has the SSV callback (or
   *  gave up waiting for it) with the server's balance and usage applied —
   *  the optimistic +N the result already shows is reconciled by then. */
  settled?: Promise<AdSettlement>;
}

/** The server would not start a paid ad: a cap is reached. */
export class AdLimitReachedError extends Error {
  constructor() {
    super("You've earned the ad credits available for now.");
    this.name = 'AdLimitReachedError';
  }
}

const apiUrl = sharedSessionApiUrl;
const nativeAppIds =
  process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID &&
  process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID;
// The single shared `SessionManager` (ai/sessionInstance.ts) — a rewarded-ad
// grant must land on the same identity (device or signed-in user) that just
// signed in, not a separately-cached anonymous one.
const session = sharedSession;

export function adsConfigured(): boolean {
  return Boolean(apiUrl && nativeAppIds && Platform.OS !== 'web');
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  if (!session) throw new Error('PhotoPilot API is not configured.');
  const response = await session.authenticatedFetch(path, init);
  if (response.status === 429) throw new AdLimitReachedError();
  if (!response.ok) throw new Error('Rewarded ads are unavailable right now.');
  return response;
}

function usageFrom(data: {
  ads_today?: number;
  ads_this_week?: number;
  daily_cap?: number;
  weekly_cap?: number;
  grant_credits?: number;
}): AdUsage | null {
  if (typeof data.ads_today !== 'number' || typeof data.ads_this_week !== 'number') return null;
  return {
    adsToday: data.ads_today,
    adsThisWeek: data.ads_this_week,
    dailyCap: data.daily_cap ?? 0,
    weeklyCap: data.weekly_cap ?? 0,
    grantCredits: data.grant_credits ?? AD_REWARD_GRANT_CREDITS,
  };
}

/** The server's balance and paid-ad usage, applied to the balance store. */
export async function adUsage(): Promise<AdUsage | null> {
  const response = await api('/v1/ads/progress');
  const data = await response.json();
  useEntitlementStore.getState().applyServerBalance(data.credits);
  return usageFrom(data);
}

export async function consumeDownloadReward(): Promise<boolean> {
  const response = await api('/v1/ads/download/consume', { method: 'POST' });
  return (await response.json()).allowed === true;
}

type AdsModule = typeof import('react-native-google-mobile-ads');
type Attempt = { attempt_id: string; ad_unit_id: string; device_id: string };
type RewardedAdInstance = ReturnType<AdsModule['RewardedAd']['createForAdRequest']>;

let sdk: Promise<AdsModule> | null = null;
/** The SDK once per launch, not once per ad. */
function adsSdk(): Promise<AdsModule> {
  if (!sdk) {
    sdk = (async () => {
      const ads = await import('react-native-google-mobile-ads');
      await ads.default().setRequestConfiguration({ tagForChildDirectedTreatment: false });
      await ads.default().initialize();
      return ads;
    })();
    sdk.catch(() => {
      sdk = null;
    });
  }
  return sdk;
}

/** An ad loaded ahead of the tap, with the server attempt it reports to. */
interface Prepared {
  purpose: AdPurpose;
  attempt: Attempt;
  ad: RewardedAdInstance;
  loaded: Promise<boolean>;
  createdAt: number;
  /** Who the server attempt pays: it captures the signed-in user when it is
   *  created, so an ad prepared before a sign-in or sign-out is stale. */
  userId: string | null;
}
let prepared: Prepared | null = null;
/** Server attempts expire after an hour (`services/ads.complete_attempt`). */
const PREPARED_MAX_AGE_MS = 45 * 60 * 1000;

async function prepare(purpose: AdPurpose): Promise<Prepared> {
  const userId = useAccountStore.getState().userId;
  const response = await api('/v1/ads/attempts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ purpose }),
  });
  const attempt: Attempt = await response.json();
  const { RewardedAd, RewardedAdEventType, AdEventType } = await adsSdk();
  const ad = RewardedAd.createForAdRequest(attempt.ad_unit_id, {
    requestNonPersonalizedAdsOnly: true,
    serverSideVerificationOptions: {
      userId: attempt.device_id,
      customData: attempt.attempt_id,
    },
  });
  const loaded = new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => done(false), 30000);
    const offLoaded = ad.addAdEventListener(RewardedAdEventType.LOADED, () => done(true));
    const offError = ad.addAdEventListener(AdEventType.ERROR, () => done(false));
    function done(value: boolean) {
      clearTimeout(timeout);
      offLoaded();
      offError();
      resolve(value);
    }
    ad.load();
  });
  return { purpose, attempt, ad, loaded, createdAt: Date.now(), userId };
}

/** Load the next `'generate'` ad in the background, so the next tap plays it
 *  without the load wait. Silently does nothing when ads are unavailable or
 *  a cap is reached — the tap itself reports those. */
export function preloadRewardedAd(purpose: AdPurpose = 'generate'): void {
  if (!adsConfigured() || prepared?.purpose === purpose) return;
  prepare(purpose).then(
    (next) => {
      if (prepared) return; // a tap took over meanwhile
      prepared = next;
      next.loaded.then((ok) => {
        if (!ok && prepared === next) prepared = null;
      });
    },
    () => undefined
  );
}

async function takePrepared(purpose: AdPurpose): Promise<Prepared> {
  const ready = prepared;
  prepared = null;
  if (
    ready &&
    ready.purpose === purpose &&
    ready.userId === useAccountStore.getState().userId &&
    Date.now() - ready.createdAt < PREPARED_MAX_AGE_MS
  ) {
    if (await ready.loaded) return ready;
  }
  return prepare(purpose);
}

/** Wait for Google's SSV callback to reach the server, then apply the
 *  server's balance. Gives up after ~20 s and re-reads the balance instead,
 *  which undoes an optimistic credit the server never granted. */
async function settle(attemptId: string): Promise<AdSettlement> {
  for (let i = 0; i < 20; i += 1) {
    try {
      const data = await (await api(`/v1/ads/attempts/${attemptId}`)).json();
      if (data.completed) {
        useEntitlementStore.getState().applyServerBalance(data.credits);
        return { confirmed: true, usage: usageFrom(data) };
      }
    } catch {
      // A blip mid-poll is not a verdict; keep waiting.
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  try {
    return { confirmed: false, usage: await adUsage() };
  } catch {
    return { confirmed: false, usage: null };
  }
}

/** Play one rewarded ad.
 *
 *  `'generate'` pays `AD_REWARD_GRANT_CREDITS`, and the balance shows it the
 *  moment Google reports the reward — the server still decides, and
 *  `settled` swaps in its numbers when the callback lands (or rolls the
 *  optimistic credit back if it never does). Spending is server-checked,
 *  so the early number can never let anyone spend credits they do not have.
 *
 *  `'download'` waits for the server before resolving: the save it unlocks
 *  is gated server-side and must not start before that. */
export async function watchRewardedAd(
  purpose: AdPurpose,
  grantCredits: number = AD_REWARD_GRANT_CREDITS
): Promise<AdResult> {
  if (!adsConfigured()) throw new Error('Rewarded ads are not configured yet.');
  const { attempt, ad } = await takePrepared(purpose);
  const { RewardedAdEventType, AdEventType } = await adsSdk();

  let earned = false;
  const played = await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      ad.removeAllListeners();
      resolve(value);
    };
    ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
      earned = true;
    });
    ad.addAdEventListener(AdEventType.CLOSED, () => finish(earned));
    ad.addAdEventListener(AdEventType.ERROR, () => finish(false));
    ad.show().catch(() => finish(false));
  });
  const store = useEntitlementStore.getState();
  if (!played) return { completed: false, credits: store.credits };

  if (purpose === 'generate') {
    store.optimisticCredit(grantCredits);
    return {
      completed: true,
      credits: useEntitlementStore.getState().credits,
      settled: settle(attempt.attempt_id),
    };
  }

  // Google's callback can arrive after the local earned-reward event. The
  // server remains the sole authority for save permission.
  for (let i = 0; i < 20; i += 1) {
    const data = await (await api(`/v1/ads/attempts/${attempt.attempt_id}`)).json();
    if (data.completed) {
      store.applyServerBalance(data.credits);
      return { completed: true, credits: data.credits };
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return { completed: false, credits: useEntitlementStore.getState().credits };
}
