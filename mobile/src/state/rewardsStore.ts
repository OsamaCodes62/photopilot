// mobile/src/state/rewardsStore.ts
//
// The Earn credits screen's state, and the one thing every OTHER screen
// needs from it: whether today's check-in is still unclaimed.
//
// Two of the handoff's six touch points are just that flag —
// `Design/design_handoff_home_rn/README.md` §4.1 (an ember dot on the credit
// pill "while a reward is unclaimed") and §4.2 (the Home strip, which
// "disappears once claimed — it is not a permanent fixture"). Keeping it in
// a store rather than in EarnCreditsScreen's own state is what lets Home
// render either without mounting that screen.
//
// The data itself is `commerce/rewards.ts`, which is a documented
// placeholder until the backend owns the streak — read that file's header
// before trusting `streakDay`.
import { create } from 'zustand';
import {
  DEFAULT_AD_LIMITS,
  EMPTY_REWARDS,
  RewardsSnapshot,
  loadRewards,
  watchAd,
} from '../commerce/rewards';
import { useEntitlementStore } from './entitlementStore';
import { AdLimitReachedError, type AdUsage, adUsage, preloadRewardedAd } from '../commerce/ads';

interface RewardsState extends RewardsSnapshot, AdUsage {
  /** False until the first `hydrate` resolves. Home's strip stays hidden
   *  while it is false rather than flashing in and out on every cold start. */
  hydrated: boolean;
  /** An ad is on screen right now. */
  claiming: boolean;
  /** User-facing, already phrased — see ai/types.ts's AiFailure.message for
   *  the same convention. Null when nothing has failed. */
  error: string | null;

  hydrate(): Promise<void>;
  /** Watch one paid ad. Resolves as soon as it closes, with the credit and
   *  the counters already moved; the server's verdict follows in the
   *  background and corrects both if it disagrees. */
  watchCheckInAd(): Promise<void>;
  clearError(): void;
}

const EMPTY_USAGE: AdUsage = { adsToday: 0, adsThisWeek: 0, ...DEFAULT_AD_LIMITS };

export const useRewardsStore = create<RewardsState>((set, get) => ({
  ...EMPTY_REWARDS,
  ...EMPTY_USAGE,
  hydrated: false,
  claiming: false,
  error: null,

  async hydrate() {
    const snapshot = await loadRewards();
    set({ ...snapshot, hydrated: true });
    try {
      const usage = await adUsage();
      if (usage) set(usage);
    } catch {
      // Offline or ads unavailable: keep the defaults; a tap reports why.
    }
    if (!useEntitlementStore.getState().subscribed && adsLeftToday(get()) > 0) preloadRewardedAd();
  },

  async watchCheckInAd() {
    // Ads are free-tier only; the server refuses them for subscribers.
    if (get().claiming || adsLeftToday(get()) === 0 || useEntitlementStore.getState().subscribed) return;
    set({ claiming: true, error: null });
    try {
      const watched = await watchAd(get().grantCredits);
      if (!watched.completed) {
        set({ ...watched.snapshot, claiming: false });
        return;
      }
      // Optimistic: the balance already shows the credit (commerce/ads.ts);
      // count the ad against both caps now too.
      const { adsToday, adsThisWeek } = get();
      set({
        ...watched.snapshot,
        adsToday: adsToday + 1,
        adsThisWeek: adsThisWeek + 1,
        claiming: false,
      });
      if (adsLeftToday(get()) > 0) preloadRewardedAd();
      const { confirmed, usage } = await watched.settled;
      if (usage) set(usage);
      if (!confirmed) {
        set({ error: "We couldn't confirm that ad yet. Your balance shows what the server has." });
      }
    } catch (e) {
      if (e instanceof AdLimitReachedError) {
        // The server's caps are reached: show it, rather than a retry.
        // Zero left until the server says which cap it was.
        set({ claiming: false, adsToday: get().dailyCap });
        adUsage().then((usage) => usage && set(usage), () => undefined);
        return;
      }
      // "A failed or unavailable ad must not consume the attempt. Show the
      // error and leave the counter where it was." The counter is only ever
      // written by a completed ad, so there is nothing to roll back.
      set({
        claiming: false,
        error: e instanceof Error ? e.message : 'That ad could not be loaded. Please try again.',
      });
    }
  },

  clearError() {
    set({ error: null });
  },
}));

/** Paid ads still available today: whichever cap is closer. */
export function adsLeftToday(state: AdUsage): number {
  return Math.max(0, Math.min(state.dailyCap - state.adsToday, state.weeklyCap - state.adsThisWeek));
}

/** Whether it is the weekly cap, not today's, that is used up. */
export function weekUsedUp(state: AdUsage): boolean {
  return state.adsThisWeek >= state.weeklyCap;
}
