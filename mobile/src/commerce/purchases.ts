import { Linking, Platform } from 'react-native';
import type { PurchasesPackage } from 'react-native-purchases';
import { sharedSession, sharedSessionApiUrl } from '../ai/sessionInstance';
import { signInWithApple, signInWithGoogle, useAccountStore } from './signIn';
import { useEntitlementStore } from '../state/entitlementStore';
import { fetchMe } from './me';
import { purchasesConfig } from './purchasesConfig';
import { PRO_TIERS, tierFor } from './pricing';

export interface StoreOffer {
  id: string;
  kind: 'credits' | 'pro';
  title: string;
  price: string;
  package: PurchasesPackage;
}

// The single shared `SessionManager` (ai/sessionInstance.ts) — never a
// locally-constructed one. `buyOffer` below signs in via commerce/signIn.ts
// and then immediately makes authenticated calls through `session`; that
// only sees the fresh user token because it is the SAME instance signIn.ts
// just called `completeSignIn` on, not a separately-cached one.
const apiUrl = sharedSessionApiUrl;
const session = sharedSession;
let configured = false;
let supportedProducts: string[] = [];

// What the plans screen last learned, kept for the life of the app so opening
// it again (or the first time, after `prefetchPlans` ran at launch) draws real
// prices and the held plan on its first frame instead of an empty list that
// fills in a second or two later. Always revalidated by the screen; cleared
// when a purchase or restore changes what is held.
let offersCache: StoreOffer[] | null = null;
/** `undefined` = not asked yet; `null` = asked, nothing held. */
let planCache: string | null | undefined;

export function cachedOffers(): StoreOffer[] | null {
  return offersCache;
}

export function cachedPlanId(): string | null | undefined {
  return planCache;
}

function publicKey(): string | undefined {
  const key =
    Platform.OS === 'ios'
      ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY
      : Platform.OS === 'android'
        ? process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY
        : undefined;
  // A RevenueCat Test Store key (`test_…`) in a release build makes the SDK
  // show "Wrong API Key" and CLOSE THE APP the moment `configure` runs —
  // which is the paywall or Earn credits opening. Only development builds
  // may use one; a release build treats it as no key, so purchases read as
  // "not configured yet" until the real `goog_` / `appl_` key is set.
  if (key?.startsWith('test_') && !__DEV__) return undefined;
  return key;
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  if (!session) throw new Error('PhotoPilot API is not configured.');
  const response = await session.authenticatedFetch(path, init);
  if (!response.ok) throw new Error('Purchases are unavailable right now.');
  return response;
}

async function initialize(): Promise<typeof import('react-native-purchases').default> {
  const key = publicKey();
  if (!key || !apiUrl) throw new Error('Store purchases are not configured yet.');
  // Asked once per launch (commerce/purchasesConfig.ts), not per paywall open.
  const ready = await purchasesConfig();
  if (!ready) throw new Error('Purchases are unavailable right now.');
  if (!ready.ready) throw new Error('Store purchases are not configured yet.');
  supportedProducts = ready.products ?? [];
  const Purchases = (await import('react-native-purchases')).default;
  if (!configured) {
    // `/v1/me` only to learn which identity to configure RevenueCat with —
    // once configured, identity changes go through `Purchases.logIn`, so
    // later opens need no round trip at all.
    const me = await fetchMe({ maxAgeMs: 30_000 });
    if (!me) throw new Error('Purchases are unavailable right now.');
    useEntitlementStore.getState().applyServerEntitlement(me.credits, me.subscribed);
    // Accounts spec decision #1: `appUserID` is the signed-in user once
    // there is one (already true here if sign-in happened before the first
    // call to `initialize()` — e.g. a relaunch), and stays `device_id` for
    // an anonymous caller. Switching an ALREADY-configured instance later
    // happens via `Purchases.logIn` in `commerce/signIn.ts`, not by calling
    // `configure` again — RevenueCat does not support reconfiguring.
    if (__DEV__ && key.startsWith('test_')) quietTestStoreOfferings(Purchases);
    Purchases.configure({ apiKey: key, appUserID: me.user_id ?? me.device_id });
    configured = true;
  }
  return Purchases;
}

/** A RevenueCat Test Store key with no Test Store products on the offering
 *  makes the SDK `console.error` "no Test Store products registered" on
 *  every offerings fetch, which in a dev build is a red LogBox over the app.
 *  It is a dashboard state, not an app fault (the paywall already copes with
 *  an empty offering), so a dev build logs that one message plainly and
 *  passes everything else through at its own level, as the SDK's default
 *  handler does. */
function quietTestStoreOfferings(Purchases: typeof import('react-native-purchases').default) {
  const { LOG_LEVEL } = Purchases;
  Purchases.setLogHandler((level, message) => {
    const line = `[RevenueCat] ${message}`;
    if (level === LOG_LEVEL.ERROR && message.includes('no Test Store products')) console.log(line);
    else if (level === LOG_LEVEL.ERROR) console.error(line);
    else if (level === LOG_LEVEL.WARN) console.warn(line);
    else if (level === LOG_LEVEL.INFO) console.info(line);
    else console.debug(line);
  });
}

/** Decision #3(a)-(c): if the caller is anonymous, open the platform's own
 *  sign-in sheet as one seamless step — no separate "create an account"
 *  screen — before anything purchase-related runs. Resolves once the
 *  backend has a real `user_id` and RevenueCat has been re-keyed to it. A
 *  cancelled sign-in throws (the platform SDKs already reject with
 *  `userCancelled` / an ASAuthorizationError the same way a cancelled
 *  purchase does), which `buy()` below treats exactly like a cancelled
 *  purchase — no error banner, the paywall just stays put.
 */
async function ensureSignedIn(): Promise<void> {
  if (useAccountStore.getState().userId) return;
  if (Platform.OS === 'ios') {
    await signInWithApple();
  } else {
    await signInWithGoogle();
  }
}

/** A one-time credit pack, or a subscription.
 *
 *  Read from the product ID, NOT from its position in `supportedProducts`.
 *  The position rule ("the first two are packs") silently mislabels every
 *  offer the moment the backend's list is reordered or a tier is inserted —
 *  a subscription classified as a pack lands in the paywall's "buy credits"
 *  group and gets one-time-purchase copy on a recurring charge. */
function offerKind(productId: string): 'credits' | 'pro' {
  return productId.includes('credits') ? 'credits' : 'pro';
}

/** The store product id without Google Play's base plan. RevenueCat names a
 *  Play subscription `<subscriptionId>:<basePlanId>` (`photopilot_pro_monthly:
 *  monthly`), while the backend's product list and the receipt it grants
 *  against use the subscription id alone — compared as-is, every Android
 *  subscription was filtered out and the paywall showed no prices. One-time
 *  products and App Store / Test Store ids have no colon and pass unchanged. */
export function storeProductId(identifier: string): string {
  return identifier.split(':')[0];
}

/** The buyable offers, WITHOUT requiring a signed-in user.
 *
 *  `/v1/purchases/config` takes a device token (`DeviceDep`, not `UserDep`)
 *  and RevenueCat prices its offerings for an anonymous app user, so the
 *  paywall can show real prices to someone who has never signed in. Sign-in
 *  is `buyOffer`'s concern, at the moment of purchase — gating the PRICE on
 *  it would invent a barrier the system does not actually have. */
export async function storeOffers(): Promise<StoreOffer[]> {
  const Purchases = await initialize();
  const offerings = await Purchases.getOfferings();
  const offers = (offerings.current?.availablePackages ?? [])
    .filter((item) => supportedProducts.includes(storeProductId(item.product.identifier)))
    .map((item) => ({
      id: storeProductId(item.product.identifier),
      kind: offerKind(item.product.identifier),
      title: item.product.title,
      price: item.product.priceString,
      package: item,
    }));
  offersCache = offers;
  return offers;
}

/** Warm both caches without waiting. Called once after launch so the plans
 *  screen is already answered by the time someone opens it. Never throws:
 *  unconfigured billing or a dropped connection just leaves the screen to
 *  load on open, as before. */
export function prefetchPlans(): void {
  storeOffers().catch(() => undefined);
  currentPlanId().catch(() => undefined);
}

async function sync(): Promise<void> {
  const data = await (await api('/v1/purchases/sync', { method: 'POST' })).json();
  useEntitlementStore.getState().applyServerEntitlement(data.credits, data.subscribed);
}

/** How a switch from the plan held to the plan wanted is billed.
 *
 *  Each tier is its OWN Play subscription (`photopilot_pro_monthly`,
 *  `_yearly` ...), not a base plan of one, so Play only treats a purchase as
 *  a switch when it is told which subscription it replaces. Left alone, buying
 *  a second plan leaves the first one billing too.
 *
 *  An upgrade (longer period) starts now and the unused time on the old plan
 *  is credited; a downgrade waits for the old plan to run out, so what was
 *  paid for is used. */
export type PlanChange = 'new' | 'same' | 'upgrade' | 'downgrade';

export function planChange(currentId: string | null, targetId: string): PlanChange {
  const current = currentId ? tierFor(currentId) : undefined;
  const target = tierFor(targetId);
  if (!current || !target) return 'new';
  if (current.key === target.key) return 'same';
  const order = (key: string) => PRO_TIERS.findIndex((tier) => tier.key === key);
  return order(target.key) > order(current.key) ? 'upgrade' : 'downgrade';
}

/** The Pro plan this store account is paying for now (the subscription id
 *  without a base plan), or null. Read from the store's own customer record,
 *  because the backend only knows "subscribed", not which tier. */
export async function currentPlanId(): Promise<string | null> {
  try {
    const Purchases = await initialize();
    const info = await Purchases.getCustomerInfo();
    const active = info.activeSubscriptions
      .map(storeProductId)
      .filter((id) => supportedProducts.includes(id) && offerKind(id) === 'pro');
    planCache = active[0] ?? null;
    return planCache;
  } catch {
    return null;
  }
}

export async function buyOffer(offer: StoreOffer, currentId: string | null = null): Promise<void> {
  // Decision #3's invariant, enforced in the one place every purchase goes
  // through: (a) sign in if not already, which also does (b) resolve/create
  // the account and (c) `Purchases.logIn(user_id)` — see
  // `commerce/signIn.ts`'s `completeSignIn`. Only then (d) the native
  // purchase sheet opens, and (e) sync runs, now unable to resolve to
  // anything but that user (the backend's `UserDep` on `/v1/purchases/sync`
  // refuses an anonymous caller regardless of what this client does).
  await ensureSignedIn();
  const Purchases = await initialize();
  planCache = undefined;
  const change = offer.kind === 'pro' ? planChange(currentId, offer.id) : 'new';
  if (change === 'same') return;
  if (change === 'new' || !currentId || Platform.OS !== 'android') {
    await Purchases.purchasePackage(offer.package);
  } else {
    const { STORE_REPLACEMENT_MODE } = Purchases;
    await Purchases.purchasePackage(offer.package, null, {
      oldProductIdentifier: currentId,
      replacementMode:
        change === 'upgrade'
          ? STORE_REPLACEMENT_MODE.WITH_TIME_PRORATION
          : STORE_REPLACEMENT_MODE.DEFERRED,
    });
  }
  await sync();
}

export async function restoreStorePurchases(): Promise<void> {
  const Purchases = await initialize();
  await Purchases.restorePurchases();
  planCache = undefined;
  await sync();
}

/** Where the STORE lets a customer cancel — never a PhotoPilot screen.
 *
 *  An Apple or Google subscription can only be cancelled in the store that
 *  sold it; the backend cannot, and neither can RevenueCat. Two screens need
 *  this (Profile's `Subscription` row, and the deletion warning in 07 §5.3,
 *  where billing continuing after an account is deleted is called "the single
 *  worst outcome available in this flow"), so the URLs live here once rather
 *  than being retyped at each site.
 *
 *  Both open the store app's own subscription pane, not a marketing page. */
export const SUBSCRIPTION_SETTINGS_URL = {
  ios: 'https://apps.apple.com/account/subscriptions',
  android: 'https://play.google.com/store/account/subscriptions',
} as const;

/** The store that bills this platform's subscriptions, for user-facing copy. */
export function billingStoreName(): string {
  return Platform.OS === 'ios' ? 'Apple' : 'Google';
}

export async function openSubscriptionSettings(): Promise<void> {
  await Linking.openURL(
    Platform.OS === 'ios' ? SUBSCRIPTION_SETTINGS_URL.ios : SUBSCRIPTION_SETTINGS_URL.android,
  );
}
