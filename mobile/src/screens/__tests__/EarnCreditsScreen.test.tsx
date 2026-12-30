// The `subscribed` branch in full, and the two-ad claim button's copy.
//
// `Design/design_handoff_home_rn/README.md` §3's own table is the spec:
//
//   |                | Free               | Pro                  |
//   | Plan pill      | FREE PLAN, outline | PRO PLAN, ember tint |
//   | Allowance card | absent             | present              |
//   | Bonus row      | present            | absent               |
//   | Footer link    | go Pro             | credit packs         |
//   | Streak, 2 ads  | identical          | identical            |
//
// The Pro footer link is the one row of that table this screen does not
// implement — there is no credit-packs surface to send a subscriber to, and
// §3 forbids sending them to the subscription paywall. See the screen.
import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockNavigate = jest.fn();
const mockLoadRewards = jest.fn();

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
}));
jest.mock('../../commerce/ads', () => ({
  watchRewardedAd: jest.fn(),
  adUsage: jest.fn(() => Promise.resolve(null)),
  preloadRewardedAd: jest.fn(),
  AdLimitReachedError: class AdLimitReachedError extends Error {},
}));
// The constants stay real — they are the copy under test ("Watch an ad ·
// +10 credits" is assembled from AD_REWARD_GRANT_CREDITS) —
// but the AsyncStorage-backed reads are stubbed, so a test can put the
// screen on any day of the ladder.
jest.mock('../../commerce/rewards', () => ({
  ...jest.requireActual('../../commerce/rewards'),
  loadRewards: () => mockLoadRewards(),
  watchAd: jest.fn(),
}));

import { EarnCreditsScreen } from '../EarnCreditsScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useRewardsStore } from '../../state/rewardsStore';
import { EMPTY_REWARDS } from '../../commerce/rewards';

const METRICS = {
  frame: { x: 0, y: 0, width: 393, height: 852 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function renderScreen() {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <EarnCreditsScreen />
    </SafeAreaProvider>
  );
}

type Usage = { adsToday?: number; adsThisWeek?: number };

function setRewards(partial: Partial<typeof EMPTY_REWARDS> & Usage = {}) {
  const { adsToday = 0, adsThisWeek = adsToday, ...rest } = partial;
  const snapshot = { ...EMPTY_REWARDS, ...rest };
  mockLoadRewards.mockResolvedValue(snapshot);
  useRewardsStore.setState({
    ...snapshot,
    adsToday,
    adsThisWeek,
    dailyCap: 2,
    weeklyCap: 6,
    hydrated: true,
    claiming: false,
    error: null,
  });
}

describe('EarnCreditsScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useEntitlementStore.setState({ credits: 40, subscribed: false });
    setRewards();
  });

  it('shows a free user the FREE PLAN pill and the Pro line, and no unpaid task rewards', async () => {
    const { getByText, queryByText } = renderScreen();

    await waitFor(() => expect(getByText('FREE PLAN')).toBeTruthy());
    expect(getByText(/Or go Pro for \d+ credits a month/)).toBeTruthy();
    expect(queryByText('MONTHLY ALLOWANCE')).toBeNull();
    // Hidden until the server pays them.
    expect(queryByText("Today's tasks")).toBeNull();
    expect(queryByText(/Finish both/)).toBeNull();
  });

  it('shows a subscriber the allowance card and no upsell of any kind', async () => {
    useEntitlementStore.setState({ credits: 180, subscribed: true });
    const { getByText, queryByText } = renderScreen();

    await waitFor(() => expect(getByText('PRO PLAN')).toBeTruthy());
    expect(getByText('MONTHLY ALLOWANCE')).toBeTruthy();
    // "A subscriber must never see a subscription upsell here."
    expect(queryByText(/Or go Pro/)).toBeNull();
    // Ads are free-tier only: the server refuses them for subscribers.
    expect(queryByText('Daily check-in')).toBeNull();
    expect(queryByText(/Watch an ad/)).toBeNull();
  });

  it('offers one ad at a time, and says how many are left today', async () => {
    const { getByText } = renderScreen();

    await waitFor(() => expect(getByText('Watch an ad · +10 credits')).toBeTruthy());
    expect(getByText('2 of 2 ads left today')).toBeTruthy();
  });

  it('keeps offering ads after the check-in, until the daily cap', async () => {
    setRewards({ adsWatchedToday: 1, claimedToday: true, adsToday: 1 });
    const { getByText } = renderScreen();

    await waitFor(() => expect(getByText('Watch an ad · +10 credits')).toBeTruthy());
    expect(getByText('1 of 2 ads left today')).toBeTruthy();
  });

  it('disables the button once today\'s ads are used', async () => {
    setRewards({ adsWatchedToday: 2, claimedToday: true, adsToday: 2 });
    const { getByLabelText, getByText } = renderScreen();

    const button = await waitFor(() => getByLabelText('Come back tomorrow'));
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(getByText("You've earned today's 2 ads. More tomorrow.")).toBeTruthy();
  });

  it('says Monday once the week\'s ads are used, even on a fresh day', async () => {
    setRewards({ adsToday: 0, adsThisWeek: 6 });
    const { getByLabelText, getByText } = renderScreen();

    const button = await waitFor(() => getByLabelText('More ads on Monday'));
    expect(button.props.accessibilityState.disabled).toBe(true);
    expect(getByText("You've earned this week's 6 ads. More on Monday.")).toBeTruthy();
  });

  it('caps today by what is left of the week', async () => {
    setRewards({ adsToday: 0, adsThisWeek: 5 });
    const { getByText } = renderScreen();

    await waitFor(() => expect(getByText('1 more ad this week')).toBeTruthy());
  });

  it('surfaces an ad failure instead of moving the counter', async () => {
    setRewards();
    useRewardsStore.setState({ error: 'Rewarded ads are unavailable right now.' });
    const { getByText } = renderScreen();

    await waitFor(() => expect(getByText('Rewarded ads are unavailable right now.')).toBeTruthy());
    expect(getByText('Watch an ad · +10 credits')).toBeTruthy();
  });
});
