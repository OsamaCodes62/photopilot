import { createMockAiEditService } from '../mockService';
import type { EditRequest } from '../types';

// Real pixel rendering needs a native Skia runtime jest-expo does not
// provide (see renderGoldenHour.ts's own header comment) — mocked here so
// these tests exercise the job state machine (stages, abort, failure
// injection, credit ledger) on its own. "Genuinely different image" is
// verified on-device per plan/05-milestone-1.md Step 14's acceptance clause.
jest.mock('../renderGoldenHour', () => ({
  renderGoldenHour: jest.fn(async (sourceUri: string) => ({
    uri: `mock-render://${sourceUri}`,
    width: 1024,
    height: 1536,
  })),
}));

function makeRequest(overrides: Partial<EditRequest> = {}): EditRequest {
  return {
    projectId: 'p1',
    sourceVersionId: 'v0',
    imageUri: 'file:///original.jpg',
    prompt: 'Turn the grey sky into golden hour',
    quality: 'standard',
    mask: null,
    idempotencyKey: 'req-1',
    // The mock provider ignores these Milestone 2 fields entirely.
    projectRemoteId: null,
    sourceVersionRemoteId: null,
    referenceImageUris: [],
  sourceMimeType: 'image/jpeg',
    sourceWidth: 800,
    sourceHeight: 600,
    ...overrides,
  };
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('createMockAiEditService', () => {
  it('requires twice the standard cost for high quality', async () => {
    const service = createMockAiEditService();
    await expect(
      service.submit(makeRequest({ quality: 'high' }), new AbortController().signal)
    ).rejects.toMatchObject({ kind: 'quota' });
  });

  it('advances queued -> running -> succeeded, exposing stage 0 immediately and later stages over time', async () => {
    const service = createMockAiEditService();
    const controller = new AbortController();
    const req = makeRequest();

    const submitted = await service.submit(req, controller.signal);
    expect(submitted.status).toBe('running');
    expect(submitted.stage).toBe(0);

    await jest.runAllTimersAsync();

    const polled = await service.poll(req.idempotencyKey, controller.signal);
    expect(polled.status).toBe('succeeded');
    expect(polled.stage).toBe(2);

    const outcome = await service.result(req.idempotencyKey, controller.signal);
    expect(outcome.width).toBe(1024);
    expect(outcome.height).toBe(1536);
    expect(outcome.creditsRemaining).toBe(0); // first free credit consumed
  });

  it('the same requestId drives the renderer with the same source and yields an equivalent outcome on a retry', async () => {
    const { renderGoldenHour } = jest.requireMock('../renderGoldenHour') as {
      renderGoldenHour: jest.Mock;
    };
    const req = makeRequest({ idempotencyKey: 'req-retry' });

    const first = createMockAiEditService();
    await first.submit(req, new AbortController().signal);
    await jest.runAllTimersAsync();
    const firstOutcome = await first.result(req.idempotencyKey, new AbortController().signal);

    const second = createMockAiEditService();
    await second.submit(req, new AbortController().signal);
    await jest.runAllTimersAsync();
    const secondOutcome = await second.result(req.idempotencyKey, new AbortController().signal);

    expect(secondOutcome.imageUrl).toEqual(firstOutcome.imageUrl);
    expect(secondOutcome.width).toEqual(firstOutcome.width);
    expect(renderGoldenHour).toHaveBeenNthCalledWith(1, req.imageUri);
    expect(renderGoldenHour).toHaveBeenNthCalledWith(2, req.imageUri);
  });

  it('signal.abort() fails the job with a typed, non-retryable cancellation', async () => {
    const service = createMockAiEditService();
    const controller = new AbortController();
    const req = makeRequest({ idempotencyKey: 'req-abort' });

    await service.submit(req, controller.signal);
    controller.abort();

    await expect(service.result(req.idempotencyKey, controller.signal)).rejects.toMatchObject({
      kind: 'cancelled',
      retryable: false,
    });
  });

  it('aborting before submit is even called fails the job immediately', async () => {
    const service = createMockAiEditService();
    const controller = new AbortController();
    controller.abort();
    const req = makeRequest({ idempotencyKey: 'req-preaborted' });

    const submitted = await service.submit(req, controller.signal);
    expect(submitted.status).toBe('failed');
  });

  it('the #fail-timeout magic token fails the job with a typed timeout failure', async () => {
    const service = createMockAiEditService();
    const req = makeRequest({ idempotencyKey: 'req-fail-timeout', prompt: 'warm it up #fail-timeout' });

    await service.submit(req, new AbortController().signal);
    await jest.runAllTimersAsync();

    await expect(service.result(req.idempotencyKey, new AbortController().signal)).rejects.toMatchObject({
      kind: 'timeout',
    });
  });

  it('the #fail-safety magic token fails the job with a typed, non-retryable rejection', async () => {
    const service = createMockAiEditService();
    const req = makeRequest({ idempotencyKey: 'req-fail-safety', prompt: 'remove them #fail-safety' });

    await service.submit(req, new AbortController().signal);
    await jest.runAllTimersAsync();

    await expect(service.result(req.idempotencyKey, new AbortController().signal)).rejects.toMatchObject({
      kind: 'rejected',
      retryable: false,
    });
  });

  it('result() before completion throws rather than returning a partial outcome', async () => {
    const service = createMockAiEditService();
    const req = makeRequest({ idempotencyKey: 'req-early' });

    await service.submit(req, new AbortController().signal);
    await expect(service.result(req.idempotencyKey, new AbortController().signal)).rejects.toMatchObject({
      kind: 'server',
    });
  });
});
