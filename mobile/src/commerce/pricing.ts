// The credit denomination, mirrored from the backend so the client's
// pre-flight balance check (EditorScreen) and every user-facing amount agree
// with what the server will actually debit. The server stays authoritative:
// these numbers gate the paywall hop and label the UI, they never decide a
// balance. Backend counterparts live in app/config.py
// (`edit_credit_cost_*`, `signin_bonus_credits`, `ad_reward_grant_credits`).
export const EDIT_CREDIT_COST = {
  standard: 10,
  high: 20,
} as const;

/** Granted once per account on first sign-in (accounts spec decision #4). */
export const SIGNIN_BONUS_CREDITS = 20;

/** What one verified rewarded ad pays (backend `ad_reward_grant_credits`). */
export const AD_REWARD_GRANT_CREDITS = 10;

/** One-time pack amounts, keyed by the store-registered product id fragment.
 * The ids themselves (`photopilot_credits_5`/`_20`) are external identifiers
 * registered with the stores and deliberately NOT renamed to match these
 * amounts — they are opaque keys, not a description of what they grant. */
export const CREDIT_PACK_AMOUNTS: Record<string, number> = {
  credits_5: 50,
  credits_20: 200,
};

/** The subscription ladder, in the order the paywall lists it.
 *
 *  `credits` mirrors `Settings.pro_*_grant_credits` on the backend — it is
 *  the allowance a period grants, and since ADR-003 A5 allowances do NOT
 *  carry forward, it is also the most a subscriber ever holds at once.
 *
 *  This exists so the paywall can show the ladder BEFORE the store answers.
 *  Prices are never listed here: the store owns those, they are localised,
 *  and a hardcoded price that disagrees with what the user is charged is the
 *  one mistake a paywall must not make.
 */
export const PRO_TIERS = [
  { key: 'weekly', label: 'Weekly', credits: 70, per: 'week' },
  { key: 'monthly', label: 'Monthly', credits: 280, per: 'month' },
  { key: 'quarterly', label: 'Quarterly', credits: 750, per: 'quarter' },
  { key: 'yearly', label: 'Yearly', credits: 2600, per: 'year' },
] as const;

/** The tier whose id fragment appears in `productId`, if any. */
export function tierFor(productId: string): (typeof PRO_TIERS)[number] | undefined {
  return PRO_TIERS.find((tier) => productId.includes(tier.key));
}

/** Indicative prices for DESIGN PREVIEW ONLY, from
 *  plan/16-pricing-and-margin.md §7's recommended list.
 *
 *  Double-gated and cannot reach a released build: it needs `__DEV__` (false
 *  in any production bundle) AND `EXPO_PUBLIC_PREVIEW_PRICES=1`. It exists
 *  because a dev machine has no RevenueCat keys, so the paywall has no prices
 *  to lay out and the design cannot be judged.
 *
 *  A real offer ALWAYS wins over this. Never relax either gate: a shipped
 *  build showing a hardcoded USD price to someone billed in another currency
 *  is both a store-review failure and a lie to a buyer. */
export const PREVIEW_PRICES: Record<string, string> | null =
  __DEV__ && process.env.EXPO_PUBLIC_PREVIEW_PRICES === '1'
    ? { weekly: '$2.99', monthly: '$7.99', quarterly: '$20.99', yearly: '$71.99' }
    : null;

/** "189 credits" — how a balance is written everywhere it is shown. */
export function creditsText(credits: number): string {
  return `${credits.toLocaleString('en-US')} credit${credits === 1 ? '' : 's'}`;
}
