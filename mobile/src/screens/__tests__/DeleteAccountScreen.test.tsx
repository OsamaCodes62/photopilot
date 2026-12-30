// plan/07 §5.3: "Deletion must not be reachable by accident. Two deliberate
// steps (typed word + explicit button), never a single destructive tap."
// Drawn as Design/design_handoff_profile 4g.
import React from 'react';
import { fireEvent, render as rtlRender, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockDeleteAccount = jest.fn();
const mockOpenSubscriptionSettings = jest.fn();
const mockGoBack = jest.fn();

// Each factory forwards through an arrow rather than handing over the jest.fn
// itself. The factory is evaluated during the hoisted `import` below — before
// the `const mockX = jest.fn()` lines above have run — so a direct reference
// captures `undefined`.
jest.mock('../../commerce/account', () => ({
  deleteAccount: (...args: unknown[]) => mockDeleteAccount(...args),
}));
jest.mock('../../commerce/purchases', () => ({
  billingStoreName: () => 'Apple',
  openSubscriptionSettings: (...args: unknown[]) => mockOpenSubscriptionSettings(...args),
}));
// The sheet frame (design/profile/SheetModal.tsx) closes itself through the
// navigator: it slides away, then goes back.
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ canGoBack: () => true, goBack: (...args: unknown[]) => mockGoBack(...args) }),
}));

import { CONFIRMATION_WORD, DeleteAccountScreen, confirmationMatches } from '../DeleteAccountScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { useToastStore } from '../../state/toastStore';

const navigation = { popToTop: jest.fn() };

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

function renderScreen() {
  return rtlRender(
    <SafeAreaProvider initialMetrics={METRICS}>
      <DeleteAccountScreen navigation={navigation as never} route={{} as never} />
    </SafeAreaProvider>
  );
}

const CONFIRM = 'Delete my account permanently';
const INPUT = `Type ${CONFIRMATION_WORD} to confirm account deletion`;

describe('DeleteAccountScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDeleteAccount.mockResolvedValue({ bytesFreed: 0, failures: [], serverDeleted: true });
    useEntitlementStore.setState({ subscribed: false, credits: 189 });
    useToastStore.setState({ message: null, tone: 'success' });
  });

  it('does not delete on the first tap — the button starts disabled', () => {
    const { getByLabelText } = renderScreen();

    fireEvent.press(getByLabelText(CONFIRM));

    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });

  it('stays disabled while the typed word is incomplete', () => {
    const { getByLabelText } = renderScreen();

    fireEvent.changeText(getByLabelText(INPUT), 'DEL');
    fireEvent.press(getByLabelText(CONFIRM));

    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });

  // The handoff: "Type DELETE to confirm (case-insensitive)".
  it('matches the word whatever its case, but not a near miss', () => {
    expect(confirmationMatches('DELETE')).toBe(true);
    expect(confirmationMatches(' delete ')).toBe(true);
    expect(confirmationMatches('Delete')).toBe(true);
    expect(confirmationMatches('DELET')).toBe(false);
    expect(confirmationMatches('DELETE ME')).toBe(false);
  });

  it('deletes once the word is typed and the button pressed', async () => {
    const { getByLabelText } = renderScreen();

    fireEvent.changeText(getByLabelText(INPUT), 'delete');
    fireEvent.press(getByLabelText(CONFIRM));

    await waitFor(() => expect(mockDeleteAccount).toHaveBeenCalledTimes(1));
  });

  it('names the live credit balance among what will be lost', () => {
    const { getByText } = renderScreen();

    expect(getByText('Your 189 remaining credits')).toBeTruthy();
  });

  it('returns to the top of the stack and confirms with a toast', async () => {
    const { getByLabelText } = renderScreen();

    fireEvent.changeText(getByLabelText(INPUT), CONFIRMATION_WORD);
    fireEvent.press(getByLabelText(CONFIRM));

    // popToTop, not navigate: screens below may be bound to projects whose
    // files no longer exist.
    await waitFor(() => expect(navigation.popToTop).toHaveBeenCalledTimes(1));
    expect(useToastStore.getState().message).toBe('Account deleted');
    expect(useToastStore.getState().tone).toBe('success');
  });

  it('names what survived when part of the local wipe failed', async () => {
    mockDeleteAccount.mockResolvedValue({
      bytesFreed: 0,
      failures: ['project files'],
      serverDeleted: true,
    });
    const { getByLabelText } = renderScreen();

    fireEvent.changeText(getByLabelText(INPUT), CONFIRMATION_WORD);
    fireEvent.press(getByLabelText(CONFIRM));

    await waitFor(() => expect(useToastStore.getState().tone).toBe('error'));
    expect(useToastStore.getState().message).toContain('project files');
  });

  it('stays on the sheet and offers a retry when the server refuses', async () => {
    mockDeleteAccount.mockRejectedValue(new Error('Your account could not be deleted right now.'));
    const { getByLabelText, findByText } = renderScreen();

    fireEvent.changeText(getByLabelText(INPUT), CONFIRMATION_WORD);
    fireEvent.press(getByLabelText(CONFIRM));

    expect(await findByText('Your account could not be deleted right now.')).toBeTruthy();
    expect(navigation.popToTop).not.toHaveBeenCalled();
  });

  // "the single worst outcome available in this flow" — §5.3.
  it('warns a subscriber that deleting does not cancel billing', () => {
    useEntitlementStore.setState({ subscribed: true });
    const { getByText } = renderScreen();

    expect(getByText(/is billed by Apple and is not cancelled by deleting your account/i)).toBeTruthy();
  });

  it('gives the subscriber a route to cancel', () => {
    useEntitlementStore.setState({ subscribed: true });
    const { getByLabelText } = renderScreen();

    fireEvent.press(getByLabelText('Open Apple subscription settings'));

    expect(mockOpenSubscriptionSettings).toHaveBeenCalledTimes(1);
  });

  it('still tells a free user that store subscriptions are separate', () => {
    const { getByText } = renderScreen();
    expect(getByText(/An active App Store subscription is not cancelled automatically/)).toBeTruthy();
  });

  it('Keep my account leaves without deleting', () => {
    const { getByLabelText } = renderScreen();

    fireEvent.press(getByLabelText('Keep my account'));

    expect(mockGoBack).toHaveBeenCalledTimes(1);
    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });
});
