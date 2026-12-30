// Design/design_handoff_profile 4a / 4b / 4z. What is worth pinning here:
// the subscriber never sees an upsell (plan/07 §5.1 — "the single most likely
// place to accidentally show a paying customer an upsell"), the guest and
// signed-in states each get their own entry points, and nothing on this
// screen can end a session in one tap — Sign out and Delete account live on
// Account now.
import React from 'react';
import { fireEvent, render as rtlRender, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockNavigate = jest.fn();
const mockRestore = jest.fn();
const mockOpenSubscriptionSettings = jest.fn();

// Lazy forwarding, not a direct jest.fn: these factories are evaluated during
// the hoisted imports below, before the consts above are initialised.
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: (...args: unknown[]) => mockNavigate(...args) }),
}));
jest.mock('../../commerce/purchases', () => ({
  billingStoreName: () => 'Apple',
  openSubscriptionSettings: (...args: unknown[]) => mockOpenSubscriptionSettings(...args),
  restoreStorePurchases: (...args: unknown[]) => mockRestore(...args),
}));
// The screen re-reads the stored session on mount; in a test there is none,
// and letting it run would sign the "signed-in" cases straight back out.
jest.mock('../../commerce/signIn', () => ({
  ...jest.requireActual('../../commerce/signIn'),
  hydrateAccountState: jest.fn(),
}));

import { ProfileScreen } from '../ProfileScreen';
import { useAccountStore } from '../../commerce/signIn';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useProfileStore } from '../../state/profileStore';
import { useToastStore } from '../../state/toastStore';
import { EDIT_CREDIT_COST } from '../../commerce/pricing';

/** useSafeAreaInsets throws without a provider — the screen reads the bottom
 *  inset to clear the floating tab bar. */
const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 48 },
};

function render(node: React.ReactElement) {
  return rtlRender(<SafeAreaProvider initialMetrics={METRICS}>{node}</SafeAreaProvider>);
}

function signIn(profile: Partial<NonNullable<ReturnType<typeof useProfileStore.getState>['profile']>> = {}) {
  useAccountStore.setState({ userId: 'user-1' });
  useProfileStore.setState({
    profile: { name: 'Maya Rao', email: 'maya.r@gmail.com', avatarUrl: null, avatarId: null, ...profile },
    pendingAvatarUri: null,
  });
}

describe('ProfileScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRestore.mockResolvedValue(undefined);
    useEntitlementStore.setState({ credits: 3 * EDIT_CREDIT_COST.standard, subscribed: false });
    useAccountStore.setState({ userId: null });
    useProfileStore.setState({ profile: null, pendingAvatarUri: null });
    useToastStore.setState({ message: null, tone: 'success' });
  });

  describe('credits card', () => {
    it('shows the free plan, the real balance, and the edit estimate as a quiet hint', () => {
      const { getByText } = render(<ProfileScreen />);

      expect(getByText('FREE PLAN')).toBeTruthy();
      expect(getByText(String(3 * EDIT_CREDIT_COST.standard))).toBeTruthy();
      expect(getByText('credits left')).toBeTruthy();
      expect(getByText('About 3 edits')).toBeTruthy();
    });

    it('sends a free user to the paywall and to Earn credits', () => {
      const { getByLabelText } = render(<ProfileScreen />);

      fireEvent.press(getByLabelText('See plans'));
      fireEvent.press(getByLabelText('Earn free credits'));

      expect(mockNavigate).toHaveBeenCalledWith('Paywall');
      expect(mockNavigate).toHaveBeenCalledWith('EarnCredits');
    });

    it('never shows a subscriber an upsell', () => {
      useEntitlementStore.setState({ subscribed: true });
      const { getByText, queryByText, getByLabelText } = render(<ProfileScreen />);

      expect(getByText('PRO PLAN')).toBeTruthy();
      expect(queryByText('FREE PLAN')).toBeNull();
      expect(queryByText('See plans')).toBeNull();

      fireEvent.press(getByLabelText('Manage plan'));
      // A subscriber's plan screen is where they switch plan or reach the store.
      expect(mockNavigate).toHaveBeenCalledWith('Paywall');
    });
  });

  describe('guest (4z)', () => {
    it('says so, and offers Sign in and Create account', () => {
      const { getByText, getByLabelText } = render(<ProfileScreen />);

      expect(getByText('You’re not signed in')).toBeTruthy();

      fireEvent.press(getByLabelText('Sign in'));
      expect(mockNavigate).toHaveBeenLastCalledWith('SignIn');

      mockNavigate.mockClear();
      fireEvent.press(getByLabelText('Create account'));
      // The email card in sign-up mode, on its own — opening the chooser
      // too presented two sheets at once.
      expect(mockNavigate.mock.calls).toEqual([['SignInEmail', { mode: 'signUp' }]]);
    });

    it('has no gear, no Account row and no photo control', () => {
      const { queryByLabelText } = render(<ProfileScreen />);

      expect(queryByLabelText('Account settings')).toBeNull();
      expect(queryByLabelText('Account')).toBeNull();
      expect(queryByLabelText('Change profile photo')).toBeNull();
    });
  });

  describe('signed in (4a / 4b)', () => {
    it('shows the name and email, and the initials until there is a photo', () => {
      signIn();
      const { getByText, getByLabelText } = render(<ProfileScreen />);

      expect(getByText('Maya Rao')).toBeTruthy();
      expect(getByText('maya.r@gmail.com')).toBeTruthy();
      expect(getByText('MR')).toBeTruthy();
      expect(getByLabelText('Add or generate a photo')).toBeTruthy();
    });

    it('falls back to the email when there is no name', () => {
      signIn({ name: null });
      const { getByText } = render(<ProfileScreen />);

      expect(getByText('maya.r@gmail.com')).toBeTruthy();
      expect(getByText('M')).toBeTruthy();
    });

    it('hides the add-a-photo pill once a photo is set', () => {
      signIn({ avatarUrl: 'https://example.com/a.jpg', avatarId: 'a1' });
      const { queryByLabelText, queryByText } = render(<ProfileScreen />);

      expect(queryByLabelText('Add or generate a photo')).toBeNull();
      expect(queryByText('MR')).toBeNull();
    });

    it('opens the photo sheet from the avatar and from the pill', () => {
      signIn();
      const { getByLabelText } = render(<ProfileScreen />);

      fireEvent.press(getByLabelText('Change profile photo'));
      fireEvent.press(getByLabelText('Add or generate a photo'));

      expect(mockNavigate.mock.calls).toEqual([['ProfilePhoto'], ['ProfilePhoto']]);
    });

    it('opens Account from the gear and from the Account row', () => {
      signIn();
      const { getByLabelText } = render(<ProfileScreen />);

      fireEvent.press(getByLabelText('Account settings'));
      fireEvent.press(getByLabelText('Account'));

      expect(mockNavigate.mock.calls).toEqual([['Account'], ['Account']]);
    });

    // The redesign's safety change: neither lives on Profile any more.
    it('offers neither Sign out nor Delete account here', () => {
      signIn();
      const { queryByLabelText } = render(<ProfileScreen />);

      expect(queryByLabelText('Sign out')).toBeNull();
      expect(queryByLabelText('Delete account')).toBeNull();
    });
  });

  it('reads the rows out with their value, so it is announced', () => {
    const { getByLabelText } = render(<ProfileScreen />);

    expect(getByLabelText('Subscription, Free')).toBeTruthy();
    expect(getByLabelText('Earn credits, Day 1')).toBeTruthy();
  });

  it('restores purchases and confirms', async () => {
    const { getByLabelText } = render(<ProfileScreen />);

    fireEvent.press(getByLabelText('Restore purchases'));

    await waitFor(() => expect(mockRestore).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useToastStore.getState().message).toBe('Purchases restored'));
  });

  it('reports a failed restore as an error, not a tick', async () => {
    mockRestore.mockRejectedValue(new Error('no store'));
    const { getByLabelText } = render(<ProfileScreen />);

    fireEvent.press(getByLabelText('Restore purchases'));

    await waitFor(() => expect(useToastStore.getState().tone).toBe('error'));
  });

  it('shows the build footer from app.json rather than a hardcoded version', () => {
    const { getByText } = render(<ProfileScreen />);
    const appJson = require('../../../app.json');

    expect(
      getByText(`PHOTOPILOT ${appJson.expo.version} · BUILD ${appJson.expo.ios.buildNumber}`),
    ).toBeTruthy();
  });

  // OPEN-ITEMS §1.2: a chevron onto a 404 is worse than no row at all.
  it('hides Privacy and Terms while no policy URLs are configured', () => {
    const { queryByText } = render(<ProfileScreen />);

    expect(queryByText('Privacy')).toBeNull();
    expect(queryByText('Terms')).toBeNull();
  });
});
