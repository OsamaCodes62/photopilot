// Two things: the startup sign-in bonus pitch's trigger condition, and the
// style gallery that replaced RECENT.
//
// The pitch's gate lives in this screen's mount effect (see HomeScreen.tsx's
// comment above it) — this is what exercises all three arms of it: the
// session latch, live anonymous/signed-in state, and the durable "already
// claimed" flag. SignInBonusModal itself (its copy, its gradient, its
// sign-in wiring) has its own test file; this one only cares whether
// HomeScreen decides to hand it `visible={true}`.
//
// The gallery covers `Design/design_handoff_home_rn/README.md` §1 and §4's
// first two touch points: RECENT is gone, the category rows are here, the
// credit pill opens the paywall (with "Earn credits free" a tap further in),
// and the Home strip is present exactly while today's check-in is unclaimed.
import React from 'react';
import { fireEvent, render, waitFor, act } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockNavigate = jest.fn();
const mockLoadRewards = jest.fn();
const mockHydrateAccountState = jest.fn();
const mockHasClaimedSignInBonus = jest.fn();

let mockAccountState: { userId: string | null } = { userId: null };

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate }),
  useFocusEffect: (cb: () => void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
  useScrollToTop: () => {},
}));
jest.mock('../../commerce/ads', () => ({
  watchRewardedAd: jest.fn(),
  adUsage: jest.fn(() => Promise.resolve(null)),
  preloadRewardedAd: jest.fn(),
  AdLimitReachedError: class AdLimitReachedError extends Error {},
}));
// Constants stay real (the strip's copy is built from them); the
// AsyncStorage-backed read is stubbed so a test can choose the day.
jest.mock('../../commerce/rewards', () => ({
  ...jest.requireActual('../../commerce/rewards'),
  loadRewards: () => mockLoadRewards(),
  watchAd: jest.fn(),
}));
jest.mock('../../commerce/signIn', () => ({
  hydrateAccountState: (...args: unknown[]) => mockHydrateAccountState(...args),
  hasClaimedSignInBonus: (...args: unknown[]) => mockHasClaimedSignInBonus(...args),
  isSignInCancelled: () => false,
  signInWithApple: jest.fn(),
  signInWithGoogle: jest.fn(),
  // A real zustand store is both a hook (call it with a selector, as
  // design/components/AccountAvatar.tsx does) and an imperative accessor
  // (`.getState()`, as this screen's own mount effect does) — this mock
  // needs to support both call shapes, not just the one HomeScreen itself
  // used before AccountAvatar existed.
  useAccountStore: Object.assign(
    (selector: (s: typeof mockAccountState) => unknown) => selector(mockAccountState),
    { getState: () => mockAccountState },
  ),
}));
jest.mock('../../design/components/SignInBonusModal', () => {
  const { Text } = require('react-native');
  return {
    SignInBonusModal: ({ visible }: { visible: boolean }) => (
      <Text testID="bonus-pitch">{visible ? 'visible' : 'hidden'}</Text>
    ),
  };
});

import { HomeScreen } from '../HomeScreen';
import { useSignInPitchStore } from '../../state/signInPitchStore';
import { useRewardsStore } from '../../state/rewardsStore';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useStyleCatalogStore } from '../../state/styleCatalogStore';
import { EMPTY_REWARDS } from '../../commerce/rewards';
import { SEED_CATEGORIES } from '../../domain/styleCatalog';

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 48 },
};

function renderHome() {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <HomeScreen />
    </SafeAreaProvider>,
  );
}

describe('HomeScreen — startup sign-in bonus pitch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLoadRewards.mockResolvedValue({ ...EMPTY_REWARDS, claimedToday: true });
    mockHydrateAccountState.mockResolvedValue(undefined);
    mockHasClaimedSignInBonus.mockResolvedValue(false);
    mockAccountState = { userId: null };
    useSignInPitchStore.setState({ shownThisSession: false });
  });

  it('shows the pitch for an anonymous device that has not claimed the bonus', async () => {
    const { getByTestId } = renderHome();

    await waitFor(() => expect(getByTestId('bonus-pitch')).toHaveTextContent('visible'));
    expect(useSignInPitchStore.getState().shownThisSession).toBe(true);
  });

  it('never shows it to an already-signed-in device', async () => {
    mockAccountState = { userId: 'user-1' };
    const { getByTestId } = renderHome();

    await waitFor(() => expect(mockHydrateAccountState).toHaveBeenCalledTimes(1));
    expect(getByTestId('bonus-pitch')).toHaveTextContent('hidden');
    expect(mockHasClaimedSignInBonus).not.toHaveBeenCalled();
  });

  it('never shows it to a device that already claimed the bonus in a prior session', async () => {
    mockHasClaimedSignInBonus.mockResolvedValue(true);
    const { getByTestId } = renderHome();

    await waitFor(() => expect(mockHasClaimedSignInBonus).toHaveBeenCalledTimes(1));
    expect(getByTestId('bonus-pitch')).toHaveTextContent('hidden');
  });

  it('does not re-arm once this session has already shown (or decided not to show) it', async () => {
    useSignInPitchStore.setState({ shownThisSession: true });
    const { getByTestId } = renderHome();

    // Give any stray microtask a turn, then assert the gate short-circuited
    // before ever asking whether the device is signed in.
    await waitFor(() => expect(getByTestId('bonus-pitch')).toHaveTextContent('hidden'));
    expect(mockHydrateAccountState).not.toHaveBeenCalled();
  });
});

describe('HomeScreen — style gallery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLoadRewards.mockResolvedValue({ ...EMPTY_REWARDS, claimedToday: true });
    mockHydrateAccountState.mockResolvedValue(undefined);
    mockHasClaimedSignInBonus.mockResolvedValue(true);
    mockAccountState = { userId: 'user-1' };
    useSignInPitchStore.setState({ shownThisSession: true });
    useEntitlementStore.setState({ credits: 40, subscribed: false });
    useStyleCatalogStore.setState({ categories: SEED_CATEGORIES, selectedCategoryId: null });
    useRewardsStore.setState({ ...EMPTY_REWARDS, hydrated: false, claiming: false, error: null });
  });

  it('has no RECENT section left', async () => {
    const { queryByText, findAllByText } = renderHome();

    expect((await findAllByText('Step into a scene')).length).toBeGreaterThan(0);
    // Projects owns the list now, and owns the delete flow with it.
    expect(queryByText('Recent')).toBeNull();
    expect(queryByText('All projects')).toBeNull();
  });

  it('lists the template categories, with their cards', async () => {
    const { findAllByText, getAllByLabelText } = renderHome();

    expect((await findAllByText('Step into a scene')).length).toBeGreaterThan(0);
    // "Every card is a button with a real label."
    expect(getAllByLabelText(/^Character swap/).length).toBeGreaterThan(0);
  });

  it('keeps the old placeholder rows off Home', async () => {
    const { findAllByText, queryByText } = renderHome();

    await findAllByText('Step into a scene');
    for (const hidden of ['Trending', 'Portrait edits', 'Restore', 'Backgrounds']) {
      expect(queryByText(hidden)).toBeNull();
    }
  });

  it('shows a row for every category the catalogue has, with a chip strip to choose between them', async () => {
    const shelf = SEED_CATEGORIES.filter((c) => !c.hiddenOnHome)[0];
    useStyleCatalogStore.setState({
      categories: [
        { ...shelf, id: 'birthdays', name: 'Birthdays' },
        { ...shelf, id: 'pets', name: 'Pets' },
      ],
    });
    const { findAllByText, findByLabelText } = renderHome();

    expect((await findAllByText('Birthdays')).length).toBeGreaterThan(0);
    expect((await findAllByText('Pets')).length).toBeGreaterThan(0);
    expect(await findByLabelText('All')).toBeTruthy();
  });

  it('shows no chip strip when there is only one category to choose', async () => {
    useStyleCatalogStore.setState({ categories: SEED_CATEGORIES.slice(0, 1) });
    const { findAllByText, queryByLabelText } = renderHome();

    await findAllByText('Step into a scene');
    // The strip would be "All" plus the one row's own name.
    expect(queryByLabelText('All')).toBeNull();
    expect(queryByLabelText('Step into a scene')).toBeNull();
  });

  it('sends the credit pill to the paywall, not Earn credits directly', async () => {
    const { getByLabelText } = renderHome();

    await waitFor(() => expect(getByLabelText(/View plans/)).toBeTruthy());
    fireEvent.press(getByLabelText(/View plans/));

    expect(mockNavigate).toHaveBeenCalledWith('Paywall');
  });

  it('shows the Home strip only while today is unclaimed', async () => {
    mockLoadRewards.mockResolvedValue({ ...EMPTY_REWARDS, streakDay: 3, claimedToday: false });
    const { getByLabelText } = renderHome();

    await waitFor(() =>
      expect(getByLabelText('Day 3 ready. Watch an ad for 10 credits')).toBeTruthy()
    );
  });

  it('never shows a subscriber the ad strip (ads are free-tier only)', async () => {
    useEntitlementStore.setState({ subscribed: true });
    mockLoadRewards.mockResolvedValue({ ...EMPTY_REWARDS, streakDay: 3, claimedToday: false });
    const { queryByLabelText, findAllByText } = renderHome();

    await findAllByText('Step into a scene');
    expect(queryByLabelText(/ready/)).toBeNull();
    useEntitlementStore.setState({ subscribed: false });
  });

  it('hides the Home strip once today is claimed', async () => {
    const { queryByLabelText, findAllByText } = renderHome();

    await findAllByText('Step into a scene');
    // "It disappears once claimed — it is not a permanent fixture."
    expect(queryByLabelText(/ready/)).toBeNull();
  });
});

describe('HomeScreen while the catalogue is still arriving', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockLoadRewards.mockResolvedValue({ ...EMPTY_REWARDS, claimedToday: true });
    mockHydrateAccountState.mockResolvedValue(undefined);
    mockHasClaimedSignInBonus.mockResolvedValue(true);
    mockAccountState = { userId: 'user-1' };
    useSignInPitchStore.setState({ shownThisSession: true });
    useEntitlementStore.setState({ credits: 40, subscribed: false });
    useRewardsStore.setState({ ...EMPTY_REWARDS, hydrated: false, claiming: false, error: null });
  });

  it('ends the first row with a loading card until the catalogue has finished, then drops it', async () => {
    useStyleCatalogStore.setState({ categories: SEED_CATEGORIES, selectedCategoryId: null, syncing: true });
    const utils = renderHome();
    // Beside the row's title, where it is always on screen, and at the row's end.
    expect(utils.queryByLabelText('Loading more Step into a scene templates')).not.toBeNull();
    expect(utils.queryByLabelText('Loading more templates')).not.toBeNull();
    await act(async () => {
      useStyleCatalogStore.setState({ syncing: false });
    });
    expect(utils.queryByLabelText('Loading more Step into a scene templates')).toBeNull();
    expect(utils.queryByLabelText('Loading more templates')).toBeNull();
  });
});
