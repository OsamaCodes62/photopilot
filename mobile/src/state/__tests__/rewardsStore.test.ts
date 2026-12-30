// state/rewardsStore.ts: an ad counts the moment it closes (optimistic),
// the server's usage replaces the guess when it lands, and a cap the server
// reports turns the button off instead of showing an error.
const mockWatchAd = jest.fn();
const mockAdUsage = jest.fn();

jest.mock('../../commerce/ads', () => {
  class AdLimitReachedError extends Error {}
  return {
    AdLimitReachedError,
    adUsage: (...args: unknown[]) => mockAdUsage(...args),
    preloadRewardedAd: jest.fn(),
  };
});
jest.mock('../../commerce/rewards', () => ({
  ...jest.requireActual('../../commerce/rewards'),
  loadRewards: jest.fn(),
  watchAd: (...args: unknown[]) => mockWatchAd(...args),
}));

import { AdLimitReachedError } from '../../commerce/ads';
import { EMPTY_REWARDS } from '../../commerce/rewards';
import { adsLeftToday, useRewardsStore } from '../rewardsStore';

const checkedIn = { ...EMPTY_REWARDS, adsWatchedToday: 1, claimedToday: true };

function reset(adsToday = 0, adsThisWeek = adsToday) {
  useRewardsStore.setState({
    ...EMPTY_REWARDS,
    adsToday,
    adsThisWeek,
    dailyCap: 2,
    weeklyCap: 6,
    hydrated: true,
    claiming: false,
    error: null,
  });
}

describe('rewardsStore', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAdUsage.mockResolvedValue(null);
    reset();
  });

  it('counts the ad as soon as it closes, then takes the server usage', async () => {
    let settle: (usage: unknown) => void = () => undefined;
    const settled = new Promise<unknown>((resolve) => {
      settle = resolve;
    });
    mockWatchAd.mockResolvedValue({ snapshot: checkedIn, completed: true, settled });

    const watching = useRewardsStore.getState().watchCheckInAd();
    await new Promise<void>((resolve) => setImmediate(() => resolve()));
    // Before the server answers: already counted, button free again.
    expect(useRewardsStore.getState()).toMatchObject({ adsToday: 1, claiming: false, claimedToday: true });

    settle({ confirmed: true, usage: { adsToday: 1, adsThisWeek: 4, dailyCap: 2, weeklyCap: 6 } });
    await watching;
    expect(useRewardsStore.getState()).toMatchObject({ adsToday: 1, adsThisWeek: 4, error: null });
  });

  it('says so when the server never confirms (the balance is re-read in commerce/ads)', async () => {
    mockWatchAd.mockResolvedValue({
      snapshot: checkedIn,
      completed: true,
      settled: Promise.resolve({ confirmed: false, usage: null }),
    });

    await useRewardsStore.getState().watchCheckInAd();
    expect(useRewardsStore.getState().error).toMatch(/couldn't confirm/);
  });

  it('keeps the optimistic count when the server confirms without usage (older backend)', async () => {
    mockWatchAd.mockResolvedValue({
      snapshot: checkedIn,
      completed: true,
      settled: Promise.resolve({ confirmed: true, usage: null }),
    });

    await useRewardsStore.getState().watchCheckInAd();
    expect(useRewardsStore.getState()).toMatchObject({ adsToday: 1, error: null });
  });

  it('does not count an abandoned ad', async () => {
    mockWatchAd.mockResolvedValue({
      snapshot: EMPTY_REWARDS,
      completed: false,
      settled: Promise.resolve({ confirmed: false, usage: null }),
    });

    await useRewardsStore.getState().watchCheckInAd();
    expect(useRewardsStore.getState()).toMatchObject({ adsToday: 0, adsThisWeek: 0, error: null });
  });

  it('turns the button off when the server reports a cap', async () => {
    mockWatchAd.mockRejectedValue(new AdLimitReachedError());

    await useRewardsStore.getState().watchCheckInAd();
    expect(adsLeftToday(useRewardsStore.getState())).toBe(0);
    expect(useRewardsStore.getState().error).toBeNull();
  });

  it('does not start an ad once no paid ads are left', async () => {
    reset(2);
    await useRewardsStore.getState().watchCheckInAd();
    expect(mockWatchAd).not.toHaveBeenCalled();
  });
});
