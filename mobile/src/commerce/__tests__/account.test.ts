// The two backend contracts under test are stated in app/routers/me.py's
// docstring and are invisible from the status code alone: a retry after a
// successful delete returns 401 (meaning "already deleted", not "failed"), and
// the server deletes on the FIRST call.
const mockAuthenticatedFetch = jest.fn();
const mockWipeSession = jest.fn();
const mockWipeLocalAccountData = jest.fn();

jest.mock('../../ai/session', () => ({
  SessionManager: jest.fn().mockImplementation(() => ({
    authenticatedFetch: mockAuthenticatedFetch,
    wipeSession: mockWipeSession,
  })),
}));

jest.mock('../../persistence/accountWipe', () => ({
  wipeLocalAccountData: mockWipeLocalAccountData,
}));

const mockForgetDeletedAccount = jest.fn();
jest.mock('../signIn', () => ({
  forgetDeletedAccount: mockForgetDeletedAccount,
}));

let deleteAccount: typeof import('../account').deleteAccount;
let useEntitlementStore: typeof import('../../state/entitlementStore').useEntitlementStore;

beforeAll(() => {
  // The module captures EXPO_PUBLIC_API_URL at import time, so it has to be
  // set before the first require — HTTP mode is the configuration this flow
  // actually ships in.
  process.env.EXPO_PUBLIC_API_URL = 'https://api.example.test';
  // The store is pulled from the SAME isolated registry: a top-level import
  // would be a different module instance than the one account.ts writes to,
  // and the entitlement assertion would silently observe the wrong store.
  jest.isolateModules(() => {
    deleteAccount = require('../account').deleteAccount;
    useEntitlementStore = require('../../state/entitlementStore').useEntitlementStore;
  });
});

describe('deleteAccount', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWipeLocalAccountData.mockResolvedValue({ bytesFreed: 1234, failures: [] });
    mockWipeSession.mockResolvedValue(undefined);
    mockForgetDeletedAccount.mockResolvedValue(undefined);
    useEntitlementStore.setState({ credits: 7, subscribed: true });
  });

  it('deletes on the server, then wipes the device', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });

    const result = await deleteAccount();

    expect(mockAuthenticatedFetch).toHaveBeenCalledWith('/v1/me', { method: 'DELETE' });
    expect(result.serverDeleted).toBe(true);
    expect(result.bytesFreed).toBe(1234);
    expect(mockWipeLocalAccountData).toHaveBeenCalledTimes(1);
  });

  // Ordering is the protection: a device wiped before a failed server call
  // would strand a paid balance on an account the user can no longer reach.
  it('calls the server BEFORE touching the device', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });

    await deleteAccount();

    expect(mockAuthenticatedFetch.mock.invocationCallOrder[0]).toBeLessThan(
      mockWipeLocalAccountData.mock.invocationCallOrder[0],
    );
  });

  // The credential has to survive until the authenticated DELETE has resolved.
  it('clears the session only after the server call', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });

    await deleteAccount();

    expect(mockWipeSession).toHaveBeenCalledTimes(1);
    expect(mockAuthenticatedFetch.mock.invocationCallOrder[0]).toBeLessThan(
      mockWipeSession.mock.invocationCallOrder[0],
    );
  });

  it.each([401, 404])('treats %i as already deleted and still wipes the device', async (status) => {
    mockAuthenticatedFetch.mockResolvedValue({ status });

    const result = await deleteAccount();

    expect(result.serverDeleted).toBe(false);
    expect(mockWipeLocalAccountData).toHaveBeenCalledTimes(1);
    expect(mockWipeSession).toHaveBeenCalledTimes(1);
  });

  // A server failure leaves the account intact, so the user must be able to
  // retry — which means nothing local may have been destroyed yet.
  it('throws and touches nothing locally when the server refuses', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 500 });

    await expect(deleteAccount()).rejects.toThrow(/could not be deleted/i);
    expect(mockWipeLocalAccountData).not.toHaveBeenCalled();
    expect(mockWipeSession).not.toHaveBeenCalled();
  });

  it('propagates a network failure without wiping', async () => {
    mockAuthenticatedFetch.mockRejectedValue(new Error('offline'));

    await expect(deleteAccount()).rejects.toThrow('offline');
    expect(mockWipeLocalAccountData).not.toHaveBeenCalled();
  });

  it('reports a failed credential wipe rather than throwing', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });
    mockWipeSession.mockRejectedValue(new Error('keychain locked'));

    const result = await deleteAccount();

    expect(result.failures).toContain('sign-in credentials');
    expect(result.serverDeleted).toBe(true);
  });

  it('passes through the failures the local wipe reported', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });
    mockWipeLocalAccountData.mockResolvedValue({ bytesFreed: 0, failures: ['project files'] });

    expect((await deleteAccount()).failures).toEqual(['project files']);
  });

  // Back to a first-launch balance. In HTTP mode that is zero until a new
  // device attests — the deleted account's credits must not linger on screen.
  it('resets the entitlement to a signed-out state', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });

    await deleteAccount();

    expect(useEntitlementStore.getState().credits).toBe(0);
    expect(useEntitlementStore.getState().subscribed).toBe(false);
  });

  it('signs out of Supabase, Google and RevenueCat only once the server has deleted', async () => {
    mockAuthenticatedFetch.mockResolvedValue({ status: 204 });
    await deleteAccount();
    expect(mockForgetDeletedAccount).toHaveBeenCalledTimes(1);

    mockForgetDeletedAccount.mockClear();
    mockAuthenticatedFetch.mockResolvedValue({ status: 500 });
    await expect(deleteAccount()).rejects.toThrow();
    expect(mockForgetDeletedAccount).not.toHaveBeenCalled();
  });
});
