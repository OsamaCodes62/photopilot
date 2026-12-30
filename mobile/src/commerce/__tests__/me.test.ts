import { fetchMe, invalidateMe } from '../me';

const mockAuthenticatedFetch = jest.fn();

jest.mock('../../ai/sessionInstance', () => ({
  sharedSession: { authenticatedFetch: (...args: unknown[]) => mockAuthenticatedFetch(...args) },
}));

const response = (body: object) => ({ ok: true, json: async () => body });

describe('fetchMe', () => {
  beforeEach(() => {
    invalidateMe();
    mockAuthenticatedFetch.mockReset();
  });

  it('shares one request between concurrent callers', async () => {
    mockAuthenticatedFetch.mockResolvedValue(response({ device_id: 'd', user_id: 'u', credits: 5, subscribed: false }));
    const [a, b] = await Promise.all([fetchMe(), fetchMe()]);
    expect(a).toEqual(b);
    expect(mockAuthenticatedFetch).toHaveBeenCalledTimes(1);
  });

  it('does not hand back an answer for the identity it had before invalidateMe', async () => {
    // Sign-out invalidates while a request made as the account is still in
    // flight: its caller must not apply the account's balance and Pro to
    // what is now an anonymous device.
    let answer!: (value: unknown) => void;
    mockAuthenticatedFetch.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const asAccount = fetchMe();

    invalidateMe();
    answer(response({ device_id: 'd', user_id: 'u', credits: 280, subscribed: true }));

    await expect(asAccount).resolves.toBeNull();

    mockAuthenticatedFetch.mockResolvedValueOnce(response({ device_id: 'd', user_id: null, credits: 0, subscribed: false }));
    await expect(fetchMe({ maxAgeMs: 60_000 })).resolves.toMatchObject({ user_id: null, credits: 0 });
  });
});
