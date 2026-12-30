// mobile/src/commerce/rewards.ts
//
// The Earn credits screen's data: the daily check-in streak, today's tasks,
// and the free-tier completion bonus.
//
// ## This is a PLACEHOLDER source, and it must not ship as one
//
// `Design/design_handoff_home_rn/README.md` §"Interactions & behaviour" is
// unambiguous: "Streak state is **server-owned**: current day, ladder,
// claimed-today flag, and next-reset timestamp all arrive from the API. The
// client never computes a day boundary from device time; changing the device
// clock must not earn credits."
//
// The backend has no such endpoint. `backend/app/routers/ads.py` exposes
// `/v1/ads/attempts`, `/v1/ads/progress` and `/v1/ads/download/consume` and
// nothing else — no streak, no tasks, no ladder. So this module implements
// the shape the server WILL own, backed for now by AsyncStorage and device
// time, which is exactly the thing the handoff forbids.
//
// What that buys, and what it costs:
//   * Every credit grant is real — `watchAd` goes through `commerce/ads.ts`'s
//     `watchRewardedAd`, so each grant is server-verified (AdMob SSV) and the
//     server's caps (`ad_reward_daily_cap`, `ad_reward_weekly_cap`) decide
//     how many pay. Credits cannot be minted by this file.
//   * The STREAK is forgeable: moving the device clock forward advances the
//     day. It pays nothing on its own (the 7-day bonus and the tasks are
//     hidden until the server pays them), so the exposure is cosmetic — but
//     it is why `REWARDS_SOURCE` is exported and asserted on in the tests.
//
// To make it real, replace `loadRewards` / `persistRewards` with the API
// calls and delete `todayKey`. Nothing else in the app reads device time for
// this, and no other module needs to change.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AD_REWARD_GRANT_CREDITS, EDIT_CREDIT_COST } from './pricing';
import { type AdSettlement, watchRewardedAd } from './ads';

/** Which implementation is behind the functions below. Asserted on in
 *  `__tests__/rewards.test.ts` so this file cannot quietly ship as 'local'
 *  once an endpoint exists. */
export const REWARDS_SOURCE: 'local-placeholder' | 'server' = 'local-placeholder';

/** The day's first watched ad is its check-in; every ad after it still pays
 *  `AD_REWARD_GRANT_CREDITS`, up to the server's caps. */
export const CHECK_IN_ADS = 1;
/** The whole ladder, in days. */
export const LADDER_DAYS = 7;

/** What the check-in ad pays. */
export const CHECK_IN_CREDITS = CHECK_IN_ADS * AD_REWARD_GRANT_CREDITS;

/** The server's caps (`backend/app/config.py` `ad_reward_daily_cap` /
 *  `ad_reward_weekly_cap`), used only until `/v1/ads/progress` answers. */
export const DEFAULT_AD_LIMITS = {
  dailyCap: 2,
  weeklyCap: 6,
  grantCredits: AD_REWARD_GRANT_CREDITS,
} as const;

export interface RewardTask {
  id: string;
  name: string;
  /** Completed count and cap, e.g. 0 of 1. */
  done: number;
  total: number;
  reward: number;
}

export interface RewardsSnapshot {
  /** 1-based position on the ladder. */
  streakDay: number;
  /** True once today's check-in ad is in. */
  claimedToday: boolean;
  /** Ads watched today on this device, check-in included. */
  adsWatchedToday: number;
  tasks: RewardTask[];
  /** Whether the free-tier both-tasks bonus has been paid out. */
  bonusClaimed: boolean;
}

const STORAGE_KEY = '@photopilot/rewards/v1';

interface StoredRewards extends RewardsSnapshot {
  /** The local calendar day this snapshot describes. */
  day: string;
}

/** PLACEHOLDER. The server owns the day boundary — see the header. */
function todayKey(now = new Date()): string {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
}

function freshTasks(): RewardTask[] {
  // The handoff's task table: two tasks, both available to free and Pro.
  // There is deliberately no "watch an ad" task — the ads live in the
  // check-in, where they buy a visible reward.
  return [
    { id: 'share-edit', name: 'Share an edit', done: 0, total: 1, reward: 10 },
    { id: 'invite-friend', name: 'Invite a friend', done: 0, total: 1, reward: 20 },
  ];
}

export const EMPTY_REWARDS: RewardsSnapshot = {
  streakDay: 1,
  claimedToday: false,
  adsWatchedToday: 0,
  tasks: freshTasks(),
  bonusClaimed: false,
};

/** Roll a stored snapshot forward to today.
 *
 *  Exported and pure so the reset rule can be tested without AsyncStorage.
 *  §"Open decisions" 1 asks whether a missed day hard-resets to Day 1 or
 *  steps back one, and recommends stepping back — that is what this does.
 *  It is a RECOMMENDATION, not a signed-off decision, and it moves to the
 *  server with the rest of the ladder. */
export function rollForward(stored: StoredRewards | null, day: string): StoredRewards {
  if (!stored) return { ...EMPTY_REWARDS, day };
  if (stored.day === day) return stored;

  // A new day: tasks reset, today's ad counter resets, and the ladder either
  // advances (yesterday was claimed) or steps back one (it was not).
  const advanced = stored.claimedToday ? stored.streakDay + 1 : stored.streakDay - 1;
  return {
    day,
    // Cap the ladder rather than the streak, per the same open decision.
    streakDay: Math.min(LADDER_DAYS, Math.max(1, advanced)),
    claimedToday: false,
    adsWatchedToday: 0,
    tasks: freshTasks(),
    bonusClaimed: false,
  };
}

async function read(): Promise<StoredRewards> {
  let stored: StoredRewards | null = null;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    stored = raw ? (JSON.parse(raw) as StoredRewards) : null;
  } catch {
    stored = null;
  }
  const rolled = rollForward(stored, todayKey());
  if (!stored || stored.day !== rolled.day) await write(rolled);
  return rolled;
}

async function write(next: StoredRewards): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A failed write costs the user their streak position, not their
    // credits — those are already banked server-side by the ad grant.
  }
}

function snapshot(stored: StoredRewards): RewardsSnapshot {
  const { day: _day, ...rest } = stored;
  return rest;
}

/** Today's streak and task state. Becomes `GET /v1/rewards`. */
export async function loadRewards(): Promise<RewardsSnapshot> {
  return snapshot(await read());
}

const UNSETTLED: AdSettlement = { confirmed: false, usage: null };

export interface WatchedAd {
  snapshot: RewardsSnapshot;
  /** Whether Google reported the reward (the optimistic credit is shown). */
  completed: boolean;
  /** The server's verdict — see `AdResult.settled`. */
  settled: Promise<AdSettlement>;
}

/** Watch one paid ad. The day's first one is its check-in.
 *
 *  A failed or unavailable ad must not consume anything: the counter only
 *  moves on `completed`, and `watchRewardedAd` throwing leaves it alone.
 *  The credit is the server's — `watchRewardedAd` shows it optimistically
 *  and `settled` reconciles it. */
export async function watchAd(grantCredits?: number): Promise<WatchedAd> {
  const result = await watchRewardedAd('generate', grantCredits);
  if (!result.completed) {
    return { snapshot: snapshot(await read()), completed: false, settled: Promise.resolve(UNSETTLED) };
  }
  const stored = await read();
  const adsWatchedToday = stored.adsWatchedToday + 1;
  const next: StoredRewards = {
    ...stored,
    adsWatchedToday,
    claimedToday: adsWatchedToday >= CHECK_IN_ADS,
  };
  await write(next);
  return {
    snapshot: snapshot(next),
    completed: true,
    settled: result.settled ?? Promise.resolve(UNSETTLED),
  };
}

/** A credit balance as the user reads it: the exact number the server holds
 *  ("169 credits"), never converted into an edit count. Costs are shown in
 *  credits too ("10 credits"), so the two always agree with the backend and
 *  the operations dashboard. */
// Lives in pricing.ts (pure) so the entitlement store can use it without
// importing this module, which imports ads.ts, which imports the store.
export { creditsText } from './pricing';

/** A secondary, approximate hint only ("~16 edits"), never the headline:
 *  how many standard edits the balance roughly buys. Rounded down, so it
 *  never promises an edit the balance can't pay for. */
export function approxEditsText(credits: number): string {
  const edits = Math.floor(credits / EDIT_CREDIT_COST.standard);
  return `~${edits.toLocaleString('en-US')} edit${edits === 1 ? '' : 's'}`;
}

/** The same estimate, worded for the Profile credits card's quiet line
 *  (Design/design_handoff_profile: "About 18 edits"). */
export function aboutEditsText(credits: number): string {
  const edits = Math.floor(credits / EDIT_CREDIT_COST.standard);
  return `About ${edits.toLocaleString('en-US')} edit${edits === 1 ? '' : 's'}`;
}
