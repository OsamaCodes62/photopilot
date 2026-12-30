// mobile/src/ai/__tests__/service.test.ts
import {
  aiEditService,
  createAiEditService,
  setAiEditService,
  resetAiEditService,
} from '../service';
import { HttpAiEditService } from '../httpProvider';
import type { AiEditService, EditRequest } from '../types';

describe('aiEditService configuration and switching', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    // Capture defaults to ON in development, and Jest runs with __DEV__ true,
    // so without this every service here would come back wrapped in the
    // traffic-capture decorator and the `instanceof` assertions below — which
    // are about WHICH PROVIDER got selected, a separate question — would all
    // fail. The wrapping itself is covered by its own test at the bottom.
    process.env.EXPO_PUBLIC_CAPTURE_TRAFFIC = '0';
    // Unset for the same reason: these tests are about the raw
    // EXPO_PUBLIC_AI_PROVIDER / EXPO_PUBLIC_API_URL knobs, and the preset
    // this variable selects is designed to win outright over both — see
    // appEnv.test.ts and the dedicated tests below for the preset itself.
    delete process.env.EXPO_PUBLIC_APP_ENV;
    resetAiEditService();
  });

  afterEach(() => {
    process.env = originalEnv;
    resetAiEditService();
  });

  it('defaults to mock service when EXPO_PUBLIC_API_URL is unset in development', () => {
    delete process.env.EXPO_PUBLIC_API_URL;
    const service = createAiEditService({ isDevBuild: true });
    expect(service).not.toBeInstanceOf(HttpAiEditService);
  });

  it('honours provider=local even when an API URL is configured, so a .env can be flipped without unsetting the url', () => {
    process.env.EXPO_PUBLIC_API_URL = 'https://api.example.test';
    const service = createAiEditService({ isDevBuild: true, provider: 'local' });
    expect(service).not.toBeInstanceOf(HttpAiEditService);
  });

  it("still accepts `mock`, the setting's older spelling", () => {
    process.env.EXPO_PUBLIC_API_URL = 'https://api.example.test';
    const service = createAiEditService({ isDevBuild: true, provider: 'mock' });
    expect(service).not.toBeInstanceOf(HttpAiEditService);
  });

  describe('release builds never serve invented edits', () => {
    // The failure this guards against shipped once: with no eas.json profile
    // setting EXPO_PUBLIC_API_URL, a production build fell back to the
    // on-device mock and fabricated golden-hour edits that were
    // indistinguishable from real ones. The backend refuses the same mistake
    // twice over (Settings._production_is_real, providers/registry.py); this
    // is the client's equivalent.
    it('refuses to generate rather than falling back to the mock', async () => {
      delete process.env.EXPO_PUBLIC_API_URL;
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const service = createAiEditService({ isDevBuild: false });

      expect(service).not.toBeInstanceOf(HttpAiEditService);
      await expect(
        service.submit({} as never, new AbortController().signal),
      ).rejects.toMatchObject({ kind: 'server', retryable: false });
      expect(consoleError).toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it('ignores an explicit mock request too', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const service = createAiEditService({ provider: 'mock', isDevBuild: false });

      await expect(
        service.result('edit_1', new AbortController().signal),
      ).rejects.toMatchObject({ kind: 'server' });
      consoleError.mockRestore();
    });

    it('still uses the real backend when the API URL is configured', () => {
      const service = createAiEditService({
        apiUrl: 'https://api.photopilot.app',
        isDevBuild: false,
      });
      expect(service).toBeInstanceOf(HttpAiEditService);
    });

    it('leaves cancel harmless, so an aborting screen never throws on teardown', async () => {
      const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
      const service = createAiEditService({ isDevBuild: false });
      await expect(service.cancel('edit_1')).resolves.toBeUndefined();
      consoleError.mockRestore();
    });
  });

  it('instantiates HttpAiEditService when EXPO_PUBLIC_API_URL is configured and mock is not forced', () => {
    const service = createAiEditService({ apiUrl: 'https://api.photopilot.app' });
    expect(service).toBeInstanceOf(HttpAiEditService);
  });

  it('delegates calls through active service and allows swapping with setAiEditService', async () => {
    const mockSubmit = jest.fn().mockResolvedValue({
      editId: 'custom_job',
      status: 'running',
      pollAfterMs: 500,
    });
    const mockPoll = jest.fn().mockResolvedValue({
      editId: 'custom_job',
      status: 'succeeded',
      stage: 2,
      pollAfterMs: 0,
    });
    const mockResult = jest.fn().mockResolvedValue({
      versionId: 'v1',
      imageUrl: 'file:///v1.jpg',
      width: 100,
      height: 100,
      bytes: 100,
      creditsRemaining: 5,
    });
    const mockCancel = jest.fn().mockResolvedValue(undefined);

    const customService: AiEditService = {
      submit: mockSubmit,
      poll: mockPoll,
      result: mockResult,
      cancel: mockCancel,
    };

    setAiEditService(customService);

    const abort = new AbortController();
    const req: EditRequest = {
      projectId: 'p',
      sourceVersionId: 'v',
      imageUri: 'file:///img.jpg',
      prompt: 'test prompt',
      quality: 'standard',
      mask: null,
      idempotencyKey: 'k',
      projectRemoteId: null,
      sourceVersionRemoteId: null,
      referenceImageUris: [],
  sourceMimeType: 'image/jpeg',
      sourceWidth: 100,
      sourceHeight: 100,
    };

    const job = await aiEditService.submit(req, abort.signal);
    expect(mockSubmit).toHaveBeenCalledWith(req, abort.signal);
    expect(job.editId).toBe('custom_job');

    const polled = await aiEditService.poll('custom_job', abort.signal);
    expect(mockPoll).toHaveBeenCalledWith('custom_job', abort.signal);
    expect(polled.status).toBe('succeeded');

    const outcome = await aiEditService.result('custom_job', abort.signal);
    expect(mockResult).toHaveBeenCalledWith('custom_job', abort.signal);
    expect(outcome.versionId).toBe('v1');

    await aiEditService.cancel('custom_job');
    expect(mockCancel).toHaveBeenCalledWith('custom_job');
  });
  describe('traffic capture', () => {
    it('wraps the selected provider when capture is on, and does not when it is off', () => {
      process.env.EXPO_PUBLIC_CAPTURE_TRAFFIC = '0';
      expect(createAiEditService({ apiUrl: 'https://api.photopilot.app' })).toBeInstanceOf(
        HttpAiEditService
      );

      process.env.EXPO_PUBLIC_CAPTURE_TRAFFIC = '1';
      const wrapped = createAiEditService({ apiUrl: 'https://api.photopilot.app' });
      // Same interface, different object — the decorator is transparent to
      // callers and opaque to `instanceof`, which is the point: it has to be
      // applicable to any provider without any of them knowing.
      expect(wrapped).not.toBeInstanceOf(HttpAiEditService);
      expect(typeof wrapped.submit).toBe('function');
      expect(typeof wrapped.poll).toBe('function');
      expect(typeof wrapped.result).toBe('function');
      expect(typeof wrapped.cancel).toBe('function');
    });
  });

  describe('EXPO_PUBLIC_APP_ENV, the one-variable switch', () => {
    // `appEnv` is passed as an option throughout, not through `process.env`
    // — see service.ts's docstring on that option: a source module's own
    // `process.env.EXPO_PUBLIC_*` read is inlined to a build-time literal by
    // babel-preset-expo, so a test mutating `process.env` after the module
    // loaded cannot reach it. The option is the real seam; appEnv.test.ts
    // covers resolveAppEnvPreset itself the same way.

    it('local calls the real backend, ignoring whatever the raw EXPO_PUBLIC_AI_PROVIDER env var says', () => {
      // No `provider` option here: this is the real (non-test-seam) path,
      // where a resolved preset forces `provider` to `undefined` regardless
      // of a stale `EXPO_PUBLIC_AI_PROVIDER=local` sitting in .env — see the
      // ternary in service.ts. `options.provider` is a separate, explicit
      // override for tests only (next test), and deliberately outranks the
      // preset the same way `apiUrl` already does.
      const service = createAiEditService({ isDevBuild: true, appEnv: 'local' });
      expect(service).toBeInstanceOf(HttpAiEditService);
    });

    it('an explicit provider option still wins over the preset', () => {
      const service = createAiEditService({
        isDevBuild: true,
        appEnv: 'local',
        provider: 'mock',
      });
      expect(service).not.toBeInstanceOf(HttpAiEditService);
    });

    it('production calls the deployed Railway backend', () => {
      const service = createAiEditService({ isDevBuild: true, appEnv: 'production' });
      expect(service).toBeInstanceOf(HttpAiEditService);
    });

    it('testing calls the isolated Railway backend', () => {
      const service = createAiEditService({ isDevBuild: true, appEnv: 'testing' });
      expect(service).toBeInstanceOf(HttpAiEditService);
    });

    it('an explicit apiUrl option still wins over the preset', () => {
      const service = createAiEditService({
        isDevBuild: true,
        appEnv: 'local',
        apiUrl: 'https://api.example.test',
      });
      expect(service).toBeInstanceOf(HttpAiEditService);
    });

    it('an unrecognised value falls back to the raw knobs untouched', () => {
      delete process.env.EXPO_PUBLIC_API_URL;
      const service = createAiEditService({
        isDevBuild: true,
        appEnv: 'staging',
        provider: 'local',
      });
      expect(service).not.toBeInstanceOf(HttpAiEditService);
    });
  });
});
