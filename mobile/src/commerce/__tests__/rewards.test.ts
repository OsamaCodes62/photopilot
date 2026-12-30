// commerce/rewards.ts's load-bearing rules:
//
//   * the day's first watched ad is its check-in, and later ads still count
//     (and pay, up to the server's caps) without ticking the day again;
//   * a failed or unavailable ad must not consume the attempt.
//
// Plus a guard on the streak's reset rule, and one on the placeholder marker
// itself — see the module header for why that matters.
const mockWatchRewardedAd = jest.fn();

jest.mock('../ads', () => ({
  watchRewardedAd: (...args: unknown[]) => mockWatchRewardedAd(...args),
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CHECK_IN_ADS,
  CHECK_IN_CREDITS,
  LADDER_DAYS,
  REWARDS_SOURCE,
  watchAd,
  approxEditsText,
  creditsText,
  loadRewards,
  rollForward,
} from '../rewards';
import { AD_REWARD_GRANT_CREDITS } from '../pricing';

const completed = { completed: true, credits: 40, settled: Promise.resolve({ confirmed: true, usage: null }) };
const abandoned = { completed: false, credits: 20 };

describe('rewards', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
  });

  it('is still the local placeholder — delete this assertion when the API lands', () => {
    // A failing assertion here means someone wired the real endpoint and
    // should now also delete `todayKey` and this test. It is deliberately
    // annoying: the streak is forgeable while this says 'local-placeholder'.
    expect(REWARDS_SOURCE).toBe('local-placeholder');
  });

  it('the first ad checks the day in, and later ads still count', async () => {
    mockWatchRewardedAd.mockResolvedValue(completed);

    const first = await watchAd();
    expect(first.completed).toBe(true);
    expect(first.snapshot.adsWatchedToday).toBe(CHECK_IN_ADS);
    expect(first.snapshot.claimedToday).toBe(true);

    const second = await watchAd();
    expect(second.snapshot.adsWatchedToday).toBe(2);
    expect(second.snapshot.claimedToday).toBe(true);
  });

  it('one ad at the grant rate is what the check-in is worth', () => {
    expect(CHECK_IN_ADS).toBe(1);
    expect(CHECK_IN_CREDITS).toBe(AD_REWARD_GRANT_CREDITS);
  });

  it('an abandoned ad does not consume the attempt', async () => {
    mockWatchRewardedAd.mockResolvedValue(abandoned);

    const after = await watchAd();
    expect(after.completed).toBe(false);
    expect(after.snapshot.adsWatchedToday).toBe(0);
    expect(after.snapshot.claimedToday).toBe(false);
    expect((await loadRewards()).adsWatchedToday).toBe(0);
  });

  describe('rollForward', () => {
    const base = {
      day: '2026-9-21',
      streakDay: 3,
      claimedToday: false,
      adsWatchedToday: 0,
      tasks: [],
      bonusClaimed: false,
    };

    it('leaves today alone', () => {
      expect(rollForward(base, base.day)).toBe(base);
    });

    it('advances the ladder when yesterday was claimed', () => {
      const next = rollForward({ ...base, claimedToday: true }, '2026-9-22');
      expect(next.streakDay).toBe(4);
      expect(next.claimedToday).toBe(false);
      expect(next.adsWatchedToday).toBe(0);
    });

    it('steps back one on a missed day rather than hard-resetting', () => {
      // §"Open decisions" 1's recommendation: "step back one, and cap the
      // ladder rather than the streak". A hard reset punishes someone who
      // uses the app four days a week, which is most people.
      expect(rollForward(base, '2026-9-22').streakDay).toBe(2);
    });

    it('never falls below day 1 or climbs past the ladder', () => {
      expect(rollForward({ ...base, streakDay: 1 }, '2026-9-22').streakDay).toBe(1);
      expect(
        rollForward({ ...base, streakDay: LADDER_DAYS, claimedToday: true }, '2026-9-22').streakDay
      ).toBe(LADDER_DAYS);
    });

    it('resets today\'s tasks on a new day', () => {
      const next = rollForward({ ...base, bonusClaimed: true }, '2026-9-22');
      expect(next.bonusClaimed).toBe(false);
      expect(next.tasks.every((t) => t.done === 0)).toBe(true);
    });
  });

  it('shows the real credit balance, never a converted edit count', () => {
    expect(creditsText(169)).toBe('169 credits');
    expect(creditsText(1)).toBe('1 credit');
    expect(creditsText(0)).toBe('0 credits');
    expect(creditsText(2600)).toBe('2,600 credits');
  });

  it('offers the edit count only as an approximate, rounded-down hint', () => {
    expect(approxEditsText(169)).toBe('~16 edits');
    expect(approxEditsText(10)).toBe('~1 edit');
    expect(approxEditsText(9)).toBe('~0 edits');
  });
});
