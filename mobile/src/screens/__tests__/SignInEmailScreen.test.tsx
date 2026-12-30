// The screen used to have one "Continue" that fell back to sign-up on any
// sign-in failure, so a mistyped password produced "check your email to
// confirm your account". Each mode now does exactly one thing.
import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockSignInWithEmail = jest.fn();
const mockSignUpWithEmail = jest.fn();
const mockSendPasswordReset = jest.fn();
const mockResendConfirmationEmail = jest.fn();
const mockCloseSignInModal = jest.fn();
const mockVerifyEmailCode = jest.fn();
const mockNavigate = jest.fn();
const mockStartActivity = jest.fn();

jest.mock('expo-intent-launcher', () => ({
  startActivityAsync: (...args: unknown[]) => mockStartActivity(...args),
}));

jest.mock('../../commerce/signIn', () => {
  class EmailNotConfirmedError extends Error {}
  class InvalidCredentialsError extends Error {}
  return {
    EmailNotConfirmedError,
    InvalidCredentialsError,
    PASSWORD_RULE: 'Use at least 8 characters, with a letter and a number.',
    passwordMeetsPolicy: (p: string) => p.length >= 8 && /[A-Za-z]/.test(p) && /\d/.test(p),
    signInWithEmail: (...args: unknown[]) => mockSignInWithEmail(...args),
    signUpWithEmail: (...args: unknown[]) => mockSignUpWithEmail(...args),
    sendPasswordReset: (...args: unknown[]) => mockSendPasswordReset(...args),
    resendConfirmationEmail: (...args: unknown[]) => mockResendConfirmationEmail(...args),
    verifyEmailCode: (...args: unknown[]) => mockVerifyEmailCode(...args),
  };
});
jest.mock('../../app/closeCommercialModal', () => ({
  closeSignInModal: (...args: unknown[]) => mockCloseSignInModal(...args),
}));
jest.mock('../../app/navigationRef', () => ({
  navigate: (...args: unknown[]) => mockNavigate(...args),
}));

import { SignInEmailScreen } from '../SignInEmailScreen';
import { EmailNotConfirmedError, InvalidCredentialsError } from '../../commerce/signIn';

const navigation = {
  goBack: jest.fn(),
  replace: jest.fn(),
  getState: jest.fn(() => ({ routes: [{ name: 'Tabs' }, { name: 'SignIn' }, { name: 'SignInEmail' }] })),
};

const METRICS = {
  frame: { x: 0, y: 0, width: 393, height: 852 },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};

function renderScreen() {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <SignInEmailScreen navigation={navigation as never} route={{} as never} />
    </SafeAreaProvider>
  );
}

/** The sheet opens on "Create your account"; sign-in is its footer button. */
function renderSignIn() {
  const utils = renderScreen();
  fireEvent.press(utils.getByLabelText('Sign in'));
  return utils;
}

function fill(utils: ReturnType<typeof renderScreen>, email: string, password?: string) {
  fireEvent.changeText(utils.getByLabelText('Email'), email);
  if (password !== undefined) fireEvent.changeText(utils.getByLabelText('Password'), password);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('SignInEmailScreen', () => {
  it('opens on creating an account, with sign-in one tap away both ways', () => {
    const utils = renderScreen();
    expect(utils.getByText('Create your account')).toBeTruthy();
    expect(utils.getByText('Already have an account?')).toBeTruthy();

    fireEvent.press(utils.getByLabelText('Sign in'));
    expect(utils.getByText('Sign in with email')).toBeTruthy();
    expect(utils.getByText('New to PhotoPilot?')).toBeTruthy();

    fireEvent.press(utils.getByLabelText('Create an account'));
    expect(utils.getByText('Create your account')).toBeTruthy();
  });

  it('signs in, and never creates an account when sign-in fails', async () => {
    mockSignInWithEmail.mockRejectedValue(new Error("That email and password don't match."));
    const utils = renderSignIn();
    fill(utils, 'Person@Example.com ', 'secret12');
    fireEvent.press(utils.getByLabelText('Sign in'));

    await waitFor(() => expect(utils.getByText("That email and password don't match.")).toBeTruthy());
    expect(mockSignInWithEmail).toHaveBeenCalledWith('person@example.com', 'secret12');
    expect(mockSignUpWithEmail).not.toHaveBeenCalled();
    expect(mockCloseSignInModal).not.toHaveBeenCalled();
  });

  it('closes the sheet after a successful sign-in', async () => {
    mockSignInWithEmail.mockResolvedValue({});
    const utils = renderSignIn();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Sign in'));

    await waitFor(() => expect(mockCloseSignInModal).toHaveBeenCalled());
  });

  it('creates an account from the card it opens on, and offers to resend the email', async () => {
    mockSignUpWithEmail.mockResolvedValue(false);
    mockResendConfirmationEmail.mockResolvedValue(undefined);
    const utils = renderScreen();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Create account'));

    await waitFor(() => expect(utils.getByText(/We sent a 6-digit code to person@example.com/)).toBeTruthy());
    expect(mockSignInWithEmail).not.toHaveBeenCalled();

    fireEvent.press(utils.getByLabelText('Send a new code'));
    await waitFor(() => expect(mockResendConfirmationEmail).toHaveBeenCalledWith('person@example.com'));
  });

  // Design/design_handoff_profile 4h: Name first, optional, with the
  // initials previewed live in the field's circle.
  it('asks for a name when creating an account, and sends it with the sign-up', async () => {
    mockSignUpWithEmail.mockResolvedValue(true);
    const utils = renderScreen();
    expect(utils.getByText('The circle shows your initials until you add a photo.')).toBeTruthy();

    fireEvent.changeText(utils.getByLabelText('Name'), 'Maya Rao');
    expect(utils.getByText('MR', { includeHiddenElements: true })).toBeTruthy();
    fill(utils, 'maya.r@gmail.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Create account'));

    await waitFor(() =>
      expect(mockSignUpWithEmail).toHaveBeenCalledWith('maya.r@gmail.com', 'secret12', 'Maya Rao')
    );
  });

  it('lets the name be skipped, falling back to the email for the initials', () => {
    const utils = renderScreen();
    fill(utils, 'zed@example.com');
    expect(utils.getByText('Z', { includeHiddenElements: true })).toBeTruthy();
  });

  it('asks for no name when signing in', () => {
    const utils = renderSignIn();
    expect(utils.queryByLabelText('Name')).toBeNull();
  });

  it('links back to the Apple and Google chooser from both sign-up and sign-in', () => {
    const utils = renderScreen(); // jest runs as iOS
    fireEvent.press(utils.getByLabelText('Sign up with Apple or Google'));
    fireEvent.press(utils.getByLabelText('Sign in'));
    fireEvent.press(utils.getByLabelText('Sign in with Apple or Google'));
    expect(navigation.goBack).toHaveBeenCalledTimes(2);
  });

  it('goes back to the chooser underneath it', () => {
    const utils = renderScreen();
    fireEvent.press(utils.getByLabelText('Back to Apple and Google sign-in'));
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  it('swaps itself for the chooser when it was opened on its own', () => {
    navigation.getState.mockReturnValueOnce({ routes: [{ name: 'Tabs' }, { name: 'SignInEmail' }] });
    const utils = renderScreen();
    fireEvent.press(utils.getByLabelText('Back to Apple and Google sign-in'));
    expect(navigation.replace).toHaveBeenCalledWith('SignIn');
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  it('can open straight on sign-in', () => {
    const utils = render(
      <SafeAreaProvider initialMetrics={METRICS}>
        <SignInEmailScreen navigation={navigation as never} route={{ params: { mode: 'signIn' } } as never} />
      </SafeAreaProvider>
    );
    expect(utils.getByText('Sign in with email')).toBeTruthy();
  });

  it('offers a resend when sign-in is refused for an unconfirmed address', async () => {
    mockSignInWithEmail.mockRejectedValue(new EmailNotConfirmedError('Confirm your email first.'));
    const utils = renderSignIn();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Sign in'));

    await waitFor(() => expect(utils.getByLabelText('Send a new code')).toBeTruthy());
  });

  it('sends a reset link from the email alone', async () => {
    mockSendPasswordReset.mockResolvedValue(undefined);
    const utils = renderSignIn();
    fireEvent.press(utils.getByLabelText('Forgot password?'));

    expect(utils.queryByLabelText('Password')).toBeNull();
    fill(utils, 'person@example.com');
    fireEvent.press(utils.getByLabelText('Send reset link'));

    await waitFor(() => expect(mockSendPasswordReset).toHaveBeenCalledWith('person@example.com'));
    expect(utils.getByText(/If there is an account for person@example.com, we sent it a 6-digit code/)).toBeTruthy();
  });

  it('confirms a new account with the emailed code', async () => {
    mockSignUpWithEmail.mockResolvedValue(false);
    mockVerifyEmailCode.mockResolvedValue('signedIn');
    const utils = renderScreen();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Create account'));

    await waitFor(() => expect(utils.getByLabelText('Code from the email')).toBeTruthy());
    fireEvent.changeText(utils.getByLabelText('Code from the email'), '482913');
    fireEvent.press(utils.getByLabelText('Confirm email'));

    await waitFor(() => expect(mockCloseSignInModal).toHaveBeenCalled());
    expect(mockVerifyEmailCode).toHaveBeenCalledWith('person@example.com', '482913', 'signup');
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('turns a reset code into the new-password step', async () => {
    mockSendPasswordReset.mockResolvedValue(undefined);
    mockVerifyEmailCode.mockResolvedValue('passwordReset');
    const utils = renderSignIn();
    fireEvent.press(utils.getByLabelText('Forgot password?'));
    fill(utils, 'person@example.com');
    fireEvent.press(utils.getByLabelText('Send reset link'));

    await waitFor(() => expect(utils.getByLabelText('Code from the email')).toBeTruthy());
    fireEvent.changeText(utils.getByLabelText('Code from the email'), '120034');
    fireEvent.press(utils.getByLabelText('Continue'));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('SetNewPassword'));
    expect(mockVerifyEmailCode).toHaveBeenCalledWith('person@example.com', '120034', 'recovery');
  });

  it('refuses anything but six digits before calling Supabase', async () => {
    mockSignUpWithEmail.mockResolvedValue(false);
    const utils = renderScreen();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Create account'));

    await waitFor(() => expect(utils.getByLabelText('Code from the email')).toBeTruthy());
    fireEvent.changeText(utils.getByLabelText('Code from the email'), '1234');
    fireEvent.press(utils.getByLabelText('Confirm email'));

    expect(utils.getByText('Enter the 6-digit code from the email.')).toBeTruthy();
    expect(mockVerifyEmailCode).not.toHaveBeenCalled();
  });

  it('shows a refused sign-in inline, and clears it on the next keystroke', async () => {
    mockSignInWithEmail.mockRejectedValue(new InvalidCredentialsError('Email or password is incorrect.'));
    const utils = renderSignIn();
    fill(utils, 'person@example.com', 'wrong-pass');
    fireEvent.press(utils.getByLabelText('Sign in'));

    await waitFor(() => expect(utils.getByText('Email or password is incorrect.')).toBeTruthy());
    fireEvent.changeText(utils.getByLabelText('Password'), 'wrong-pass2');
    expect(utils.queryByText('Email or password is incorrect.')).toBeNull();
  });

  it('does not submit an incomplete form, and says what is missing', () => {
    const utils = renderSignIn();
    fireEvent.press(utils.getByLabelText('Sign in'));
    expect(utils.getByText('Enter a valid email address.')).toBeTruthy();

    fill(utils, 'person@example.com');
    fireEvent.press(utils.getByLabelText('Sign in'));
    expect(utils.getByText('Enter your password.')).toBeTruthy();
    expect(mockSignInWithEmail).not.toHaveBeenCalled();
  });

  it('counts the code down from 10 minutes, and says when it has expired', async () => {
    jest.useFakeTimers({ now: new Date('2026-09-25T12:00:00Z') });
    try {
      mockSignUpWithEmail.mockResolvedValue(false);
      const utils = renderScreen();
      fill(utils, 'person@example.com', 'secret12');
      fireEvent.press(utils.getByLabelText('Create account'));

      await waitFor(() => expect(utils.getByText('Check your email')).toBeTruthy());
      expect(utils.getByText(/Code expires in 10:00/)).toBeTruthy();

      act(() => {
        jest.advanceTimersByTime(61_000);
      });
      expect(utils.getByText(/Code expires in 8:59/)).toBeTruthy();

      act(() => {
        jest.advanceTimersByTime(10 * 60_000);
      });
      expect(utils.getByText('This code has expired. Send a new one.')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens the mail app, falling back to Gmail on the web', async () => {
    mockSignUpWithEmail.mockResolvedValue(false);
    const openURL = jest.spyOn(Linking, 'openURL');
    openURL.mockImplementation(async (url: string) => {
      if (url === 'googlegmail://') throw new Error('not installed');
      return true;
    });
    const utils = renderScreen();
    fill(utils, 'person@example.com', 'secret12');
    fireEvent.press(utils.getByLabelText('Create account'));
    await waitFor(() => expect(utils.getByLabelText('Open Mail')).toBeTruthy());

    fireEvent.press(utils.getByLabelText('Open Mail'));
    expect(openURL).toHaveBeenCalledWith('message://');

    fireEvent.press(utils.getByLabelText('Open Gmail'));
    await waitFor(() => expect(openURL).toHaveBeenCalledWith('https://mail.google.com'));
    openURL.mockRestore();
  });

  it('on Android opens the system email app, and only then falls back to the web', async () => {
    const startActivityAsync = mockStartActivity;
    const { openMailApp } = require('../SignInEmailScreen');
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    const app = { label: 'Open email app', inbox: true, web: 'https://mail.google.com' };

    startActivityAsync.mockResolvedValueOnce(undefined);
    await openMailApp(app);
    expect(startActivityAsync).toHaveBeenCalledWith(
      'android.intent.action.MAIN',
      expect.objectContaining({ category: 'android.intent.category.APP_EMAIL' }),
    );
    expect(openURL).not.toHaveBeenCalled();

    startActivityAsync.mockRejectedValueOnce(new Error('no email app'));
    await openMailApp(app);
    expect(openURL).toHaveBeenCalledWith('https://mail.google.com');
    openURL.mockRestore();
  });

  it('holds a new password to the project policy before asking Supabase', () => {
    const utils = renderScreen();
    for (const weak of ['short1', 'lettersonly', '12345678']) {
      fill(utils, 'person@example.com', weak);
      fireEvent.press(utils.getByLabelText('Create account'));
      expect(utils.getByText('Use at least 8 characters, with a letter and a number.')).toBeTruthy();
    }
    expect(mockSignUpWithEmail).not.toHaveBeenCalled();
  });
});
