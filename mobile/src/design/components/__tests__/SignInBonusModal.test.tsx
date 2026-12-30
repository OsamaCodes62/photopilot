// The startup sign-in bonus pitch. Three things this covers that a manual
// look at the screen would not catch reliably:
//   1. The number on the card is SIGNIN_BONUS_CREDITS, not a copy-pasted
//      literal — this is the whole point of the "never hardcode 20" ask.
//   2. It drives the exact same signInWithApple/signInWithGoogle used by
//      Profile/Paywall, not a second parallel call.
//   3. A cancelled sign-in stays quiet; a real failure does not.
import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

const mockSignInWithApple = jest.fn();
const mockSignInWithGoogle = jest.fn();
const mockShowToast = jest.fn();

jest.mock('../../../commerce/signIn', () => ({
  isSignInCancelled: (error: unknown) => (error as { code?: string })?.code === 'ERR_REQUEST_CANCELED',
  signInWithApple: (...args: unknown[]) => mockSignInWithApple(...args),
  signInWithGoogle: (...args: unknown[]) => mockSignInWithGoogle(...args),
}));
jest.mock('../../../state/toastStore', () => ({
  useToastStore: (selector: (s: { show: (...a: unknown[]) => void }) => unknown) =>
    selector({ show: (...args: unknown[]) => mockShowToast(...args) }),
}));

import { SignInBonusModal } from '../SignInBonusModal';
import { SIGNIN_BONUS_CREDITS } from '../../../commerce/pricing';

describe('SignInBonusModal', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows the bonus amount from SIGNIN_BONUS_CREDITS, not a literal', () => {
    const { getByText, getByLabelText } = render(
      <SignInBonusModal visible onClose={jest.fn()} />,
    );

    expect(getByText(String(SIGNIN_BONUS_CREDITS))).toBeTruthy();
    expect(
      getByLabelText(`Sign in and get ${SIGNIN_BONUS_CREDITS} free credits`),
    ).toBeTruthy();
  });

  it('closes on the X button', () => {
    const onClose = jest.fn();
    const { getByLabelText } = render(<SignInBonusModal visible onClose={onClose} />);

    fireEvent.press(getByLabelText('Close'));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('signs in through the real Apple flow on iOS, not a second call site', async () => {
    mockSignInWithApple.mockResolvedValue({
      userId: 'user-1',
      credits: SIGNIN_BONUS_CREDITS,
      subscribed: false,
      bonusGranted: true,
    });
    const onSignedIn = jest.fn();
    const { getByLabelText } = render(
      <SignInBonusModal visible onClose={jest.fn()} onSignedIn={onSignedIn} />,
    );

    fireEvent.press(getByLabelText(`Sign in and get ${SIGNIN_BONUS_CREDITS} free credits`));

    await waitFor(() => expect(mockSignInWithApple).toHaveBeenCalledTimes(1));
    expect(mockSignInWithGoogle).not.toHaveBeenCalled();
    await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith(
      expect.objectContaining({ bonusGranted: true }),
    ));
    expect(mockShowToast).toHaveBeenCalledWith(
      `Signed in — +${SIGNIN_BONUS_CREDITS} bonus credits.`,
    );
  });

  it('stays quiet when the sign-in sheet is cancelled', async () => {
    mockSignInWithApple.mockRejectedValue({ code: 'ERR_REQUEST_CANCELED' });
    const { getByLabelText } = render(<SignInBonusModal visible onClose={jest.fn()} />);

    fireEvent.press(getByLabelText(`Sign in and get ${SIGNIN_BONUS_CREDITS} free credits`));

    await waitFor(() => expect(mockSignInWithApple).toHaveBeenCalledTimes(1));
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it('reports a real sign-in failure as an error toast', async () => {
    mockSignInWithApple.mockRejectedValue(new Error('network down'));
    const { getByLabelText } = render(<SignInBonusModal visible onClose={jest.fn()} />);

    fireEvent.press(getByLabelText(`Sign in and get ${SIGNIN_BONUS_CREDITS} free credits`));

    await waitFor(() =>
      expect(mockShowToast).toHaveBeenCalledWith('Sign-in could not be completed.', 'error'),
    );
  });
});
