import { fetchRetryingConnectionLoss, retryOnceOnConnectionLoss } from '../retryOnConnectionLoss';

describe('retryOnceOnConnectionLoss', () => {
  it('retries once when the request dies without a response', async () => {
    const attempt = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce('ok');
    await expect(retryOnceOnConnectionLoss(attempt)).resolves.toBe('ok');
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('gives up after the second failure', async () => {
    const attempt = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    await expect(retryOnceOnConnectionLoss(attempt)).rejects.toThrow('Network request failed');
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it('does not retry an abort or any other error', async () => {
    const abort = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    const attempt = jest.fn().mockRejectedValue(abort);
    await expect(retryOnceOnConnectionLoss(attempt)).rejects.toBe(abort);
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it('does not retry a request that got a response, even an error status', async () => {
    const response = { ok: false, status: 500 };
    const attempt = jest.fn().mockResolvedValue(response);
    await expect(retryOnceOnConnectionLoss(attempt)).resolves.toBe(response);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe('fetchRetryingConnectionLoss', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('sends the same request again after a lost connection', async () => {
    const response = { ok: true } as Response;
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(response);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const init = { method: 'POST', body: '{"email":"a@b.c"}' };

    await expect(fetchRetryingConnectionLoss('https://x.supabase.co/auth/v1/token', init)).resolves.toBe(response);
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'https://x.supabase.co/auth/v1/token', init);
    expect(fetchMock).toHaveBeenNthCalledWith(2, 'https://x.supabase.co/auth/v1/token', init);
  });
});
