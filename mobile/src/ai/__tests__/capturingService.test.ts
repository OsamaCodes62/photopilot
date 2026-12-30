// mobile/src/ai/__tests__/capturingService.test.ts
//
// The decorator's contract is that it is INVISIBLE to the flow it observes:
// every call delegates, every value comes back unchanged, and no failure of
// its own can turn a working generation into a failed one. That is what these
// test — the artifacts themselves are files, verified by reading them
// (scripts/pull-captures.sh), not here.
import { withTrafficCapture } from '../capturingService';
import type { AiEditService, EditJob, EditOutcome, EditRequest } from '../types';

// `mock`-prefixed so jest.mock's factory is allowed to close over them.
const mockSucceed = jest.fn();
const mockFail = jest.fn();
const mockStage = jest.fn();
const mockBeginRunCapture = jest.fn();

jest.mock('../trafficCapture', () => ({
  beginRunCapture: (...args: unknown[]) => mockBeginRunCapture(...args),
  noopCapture: () => ({
    dir: '',
    stage: () => undefined,
    succeed: async () => undefined,
    fail: () => undefined,
  }),
}));

function makeRequest(overrides: Partial<EditRequest> = {}): EditRequest {
  return {
    projectId: 'p1',
    sourceVersionId: 'v0',
    imageUri: 'file:///original.jpg',
    prompt: 'Make the sky golden',
    quality: 'standard',
    mask: null,
    idempotencyKey: 'req-1',
    projectRemoteId: null,
    sourceVersionRemoteId: null,
    referenceImageUris: [],
  sourceMimeType: 'image/jpeg',
    sourceWidth: 800,
    sourceHeight: 600,
    ...overrides,
  };
}

const OUTCOME: EditOutcome = {
  versionId: 'v1',
  imageUrl: 'file:///result.jpg',
  width: 800,
  height: 600,
  bytes: 1234,
  creditsRemaining: 7,
  versionRemoteId: null,
};

function makeInner(overrides: Partial<AiEditService> = {}): AiEditService {
  return {
    submit: jest.fn(async (): Promise<EditJob> => ({ editId: 'server-edit-1', status: 'running', stage: 0, pollAfterMs: 200 })),
    poll: jest.fn(async (editId: string): Promise<EditJob> => ({ editId, status: 'running', stage: 1, pollAfterMs: 400 })),
    result: jest.fn(async (): Promise<EditOutcome> => OUTCOME),
    cancel: jest.fn(async () => undefined),
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSucceed.mockResolvedValue(undefined);
  mockBeginRunCapture.mockResolvedValue({
    dir: 'file:///debug/run',
    stage: mockStage,
    succeed: mockSucceed,
    fail: mockFail,
  });
});

const META = { provider: 'local', endpoint: null };

describe('withTrafficCapture', () => {
  it('returns the provider’s own job and outcome unchanged', async () => {
    const inner = makeInner();
    const service = withTrafficCapture(inner, META);
    const signal = new AbortController().signal;

    const job = await service.submit(makeRequest(), signal);
    expect(job).toEqual({ editId: 'server-edit-1', status: 'running', stage: 0, pollAfterMs: 200 });
    expect(await service.result(job.editId, signal)).toBe(OUTCOME);
  });

  it('correlates later calls by the id the PROVIDER returned, not the idempotency key', async () => {
    // For the HTTP provider the server mints its own edit id, and every
    // poll/result/cancel arrives with that one. Keying the capture on the
    // request's idempotencyKey would silently drop every artifact after
    // submit for the only provider that ships.
    const inner = makeInner();
    const service = withTrafficCapture(inner, META);
    const signal = new AbortController().signal;

    const job = await service.submit(makeRequest({ idempotencyKey: 'client-key-9' }), signal);
    expect(job.editId).toBe('server-edit-1');

    await service.result(job.editId, signal);
    expect(mockSucceed).toHaveBeenCalledWith(OUTCOME);
  });

  it('records only stage CHANGES, not every poll', async () => {
    const inner = makeInner();
    const service = withTrafficCapture(inner, META);
    const signal = new AbortController().signal;
    const job = await service.submit(makeRequest(), signal);

    mockStage.mockClear();
    await service.poll(job.editId, signal);
    await service.poll(job.editId, signal);
    await service.poll(job.editId, signal);
    expect(mockStage).toHaveBeenCalledTimes(1);
  });

  it('lets a provider failure through untouched, and records it', async () => {
    const boom = Object.assign(new Error('nope'), { kind: 'server' });
    const inner = makeInner({ result: jest.fn(async () => { throw boom; }) });
    const service = withTrafficCapture(inner, META);
    const signal = new AbortController().signal;
    const job = await service.submit(makeRequest(), signal);

    await expect(service.result(job.editId, signal)).rejects.toBe(boom);
    expect(mockFail).toHaveBeenCalledWith(boom);
  });

  describe('a capture failure never breaks the generation', () => {
    // The whole point: this is a debugging aid. A full disk, a purged
    // directory or a permissions change must cost you the artifacts, never
    // the edit the user asked for.
    it('submits normally when the capture cannot even be opened', async () => {
      mockBeginRunCapture.mockRejectedValue(new Error('disk full'));
      const inner = makeInner();
      const service = withTrafficCapture(inner, META);
      const signal = new AbortController().signal;

      const job = await service.submit(makeRequest(), signal);
      expect(job.editId).toBe('server-edit-1');
      expect(await service.result(job.editId, signal)).toBe(OUTCOME);
    });

    it('returns the outcome even when writing the response artifacts rejects', async () => {
          mockSucceed.mockRejectedValue(new Error('write failed'));
      const inner = makeInner();
      const service = withTrafficCapture(inner, META);
      const signal = new AbortController().signal;

      const job = await service.submit(makeRequest(), signal);
      await expect(service.result(job.editId, signal)).resolves.toBe(OUTCOME);
    });
  });

  it('delegates cancel and stops tracking the run', async () => {
    const inner = makeInner();
    const service = withTrafficCapture(inner, META);
    const signal = new AbortController().signal;
    const job = await service.submit(makeRequest(), signal);

    await service.cancel(job.editId);
    expect(inner.cancel).toHaveBeenCalledWith(job.editId);

    mockStage.mockClear();
    await service.poll(job.editId, signal);
    expect(mockStage).not.toHaveBeenCalled(); // the run is gone; no artifacts, no crash
  });
});
