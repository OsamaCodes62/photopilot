// Email sign-in's two failure modes that only showed up on a real device: a
// confirmation link that opened the app and did nothing (it arrived as
// `?code=` under PKCE, or `#access_token` under the old implicit flow, and
// neither was read), and Supabase's error codes reaching the person verbatim.
const mockExchangeCodeForSession = jest.fn();
const mockSetSession = jest.fn();
const mockVerifyOtp = jest.fn();
const mockSignInWithPassword = jest.fn();
const mockCompleteSignIn = jest.fn();
const mockAuthenticatedFetch = jest.fn();

jest.mock('../supabase', () => ({
  googleWebClientId: () => undefined,
  supabase: () => ({
    auth: {
      exchangeCodeForSession: (...args: unknown[]) => mockExchangeCodeForSession(...args),
      setSession: (...args: unknown[]) => mockSetSession(...args),
      verifyOtp: (...args: unknown[]) => mockVerifyOtp(...args),
      signInWithPassword: (...args: unknown[]) => mockSignInWithPassword(...args),
    },
  }),
}));

jest.mock('../../ai/sessionInstance', () => ({
  sharedSession: {
    setUserSessionRenewal: () => undefined,
    completeSignIn: (...args: unknown[]) => mockCompleteSignIn(...args),
    authenticatedFetch: (...args: unknown[]) => mockAuthenticatedFetch(...args),
  },
}));

import {
  EmailNotConfirmedError,
  InvalidCredentialsError,
  finishSupabaseCallback,
  signInWithEmail,
  verifyEmailCode,
} from '../signIn';

const signInResponse = {
  ok: true,
  json: async () => ({
    token: 'user_token',
    expires_in: 900,
    user_id: 'user_1',
    device_id: 'device_1',
    credits: 20,
    subscribed: false,
    bonus_granted: false,
  }),
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthenticatedFetch.mockResolvedValue(signInResponse);
  mockExchangeCodeForSession.mockResolvedValue({
    data: { session: { access_token: 'sb_access' } },
    error: null,
  });
});

describe('finishSupabaseCallback', () => {
  it('ignores the app’s other deep links', async () => {
    expect(await finishSupabaseCallback('photopilot://bench')).toBeNull();
    expect(await finishSupabaseCallback('photopilot://auth/callback')).toBeNull();
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('signs in from a confirmation link', async () => {
    const outcome = await finishSupabaseCallback('photopilot://auth/callback?code=abc');

    expect(outcome).toBe('signedIn');
    expect(mockExchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      '/v1/auth/supabase',
      expect.objectContaining({ body: JSON.stringify({ access_token: 'sb_access' }) })
    );
    expect(mockCompleteSignIn).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user_1' }));
  });

  it('hands a reset link to the new-password step without signing in yet', async () => {
    const outcome = await finishSupabaseCallback('photopilot://auth/reset?code=abc');

    expect(outcome).toBe('passwordReset');
    expect(mockExchangeCodeForSession).toHaveBeenCalledWith('abc');
    expect(mockAuthenticatedFetch).not.toHaveBeenCalled();
  });

  it('signs in from an emailed invite, which carries the session in the fragment', async () => {
    mockSetSession.mockResolvedValue({ data: { session: { access_token: 'sb_invite' } }, error: null });

    const outcome = await finishSupabaseCallback(
      'photopilot://auth/callback#access_token=sb_invite&refresh_token=r1&type=invite'
    );

    expect(outcome).toBe('signedIn');
    expect(mockSetSession).toHaveBeenCalledWith({ access_token: 'sb_invite', refresh_token: 'r1' });
    expect(mockExchangeCodeForSession).not.toHaveBeenCalled();
    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      '/v1/auth/supabase',
      expect.objectContaining({ body: JSON.stringify({ access_token: 'sb_invite' }) })
    );
  });

  it('says an expired link has expired', async () => {
    await expect(
      finishSupabaseCallback(
        'photopilot://auth/callback#error=access_denied&error_description=Email+link+is+invalid+or+has+expired'
      )
    ).rejects.toThrow('That link has expired. Request a new one in the app.');
  });

  it('explains a link that cannot be exchanged on this phone', async () => {
    mockExchangeCodeForSession.mockResolvedValue({
      data: { session: null },
      error: { message: 'invalid flow state' },
    });
    await expect(finishSupabaseCallback('photopilot://auth/callback?code=abc')).rejects.toThrow(
      /another device/
    );
  });
});

describe('signInWithEmail', () => {
  it('turns a wrong password into something actionable', async () => {
    mockSignInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { code: 'invalid_credentials', message: 'Invalid login credentials' },
    });
    const attempt = signInWithEmail('a@b.co', 'secret1');
    await expect(attempt).rejects.toThrow('Email or password is incorrect.');
    await expect(attempt).rejects.toBeInstanceOf(InvalidCredentialsError);
  });

  it('marks an unconfirmed address so the screen can offer a resend', async () => {
    mockSignInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { code: 'email_not_confirmed', message: 'Email not confirmed' },
    });
    await expect(signInWithEmail('a@b.co', 'secret1')).rejects.toBeInstanceOf(
      EmailNotConfirmedError
    );
  });
});

describe('verifyEmailCode', () => {
  it('signs a confirmed sign-up straight in', async () => {
    mockVerifyOtp.mockResolvedValue({ data: { session: { access_token: 'sb_otp' } }, error: null });

    expect(await verifyEmailCode('a@b.co', ' 482 913 ', 'signup')).toBe('signedIn');
    expect(mockVerifyOtp).toHaveBeenCalledWith({ email: 'a@b.co', token: '482913', type: 'signup' });
    expect(mockCompleteSignIn).toHaveBeenCalled();
  });

  it('leaves a reset for the new-password step', async () => {
    mockVerifyOtp.mockResolvedValue({ data: { session: { access_token: 'sb_otp' } }, error: null });

    expect(await verifyEmailCode('a@b.co', '482913', 'recovery')).toBe('passwordReset');
    expect(mockAuthenticatedFetch).not.toHaveBeenCalled();
  });

  it('says an expired code has expired', async () => {
    mockVerifyOtp.mockResolvedValue({
      data: { session: null },
      error: { code: 'otp_expired', message: 'Token has expired or is invalid' },
    });
    await expect(verifyEmailCode('a@b.co', '482913', 'signup')).rejects.toThrow(/expired/);
  });
});
