// A bundled image's address in an Android release build is a bare drawable
// resource name, which `fetch` cannot read and never answers; a read that
// never answers must become an error, not a spinner.
const mockCtor = jest.fn();
const mockDownload = jest.fn();
const mockFromModule = jest.fn();

jest.mock('expo-asset', () => {
  // A plain constructor: Babel's class helpers may not be referenced from a mock factory.
  function Asset(this: any, descriptor: Record<string, unknown>) {
    this.localUri = null;
    this.descriptor = descriptor;
    mockCtor(descriptor);
  }
  Asset.prototype.downloadAsync = async function (this: any) {
    this.localUri = await mockDownload(this.descriptor);
    return this;
  };
  Asset.fromModule = (...args: unknown[]) => mockFromModule(...args);
  return { Asset };
});

jest.mock('../../assets/templates', () => ({
  TEMPLATE_REFERENCE_ASSETS: { 'post-cull': 101 },
  TEMPLATE_CARD_ASSETS: { 'post-cull': 202 },
  TEMPLATE_EXAMPLE_ASSETS: { 'paper-doll': [303] },
}));

import { readableUri, withTimeout, LOCAL_READ_TIMEOUT_MS } from '../localFile';
import { AiServiceError } from '../errors';

describe('readableUri', () => {
  beforeEach(() => {
    mockCtor.mockReset();
    mockDownload.mockReset();
    mockFromModule.mockReset().mockImplementation((mod: number) => ({
      101: { uri: 'assets_templates_post_cull', localUri: 'assets_templates_post_cull', type: 'jpg' },
      202: { uri: 'assets_templates_cards_post_cull', localUri: 'assets_templates_cards_post_cull', type: 'webp' },
      303: { uri: 'assets_templates_paper_doll_2', localUri: 'assets_templates_paper_doll_2', type: 'png' },
    })[mod]);
  });

  it('leaves addresses fetch can already read untouched', async () => {
    for (const uri of [
      'file:///data/user/0/com.example.photopilot/cache/photo.jpg',
      'content://media/external/images/media/42',
      'https://example.com/a.jpg',
      'data:image/png;base64,AAAA',
    ]) {
      await expect(readableUri(uri)).resolves.toBe(uri);
    }
    expect(mockCtor).not.toHaveBeenCalled();
  });

  it('copies a bare Android resource name, the release-build form, to a real cache file', async () => {
    mockDownload.mockResolvedValue('file:///cache/ExponentAsset-post-cull.jpg');
    await expect(readableUri('assets_templates_post_cull')).resolves.toBe(
      'file:///cache/ExponentAsset-post-cull.jpg',
    );
    // Built with no hash, so expo-asset does not treat it as already downloaded,
    // and typed from the catalogue so the copy keeps its real extension.
    expect(mockCtor).toHaveBeenCalledWith({
      name: '',
      type: 'jpg',
      hash: null,
      uri: 'assets_templates_post_cull',
    });
  });

  it('keeps the catalogue type for other bundled images (card, example)', async () => {
    mockDownload.mockResolvedValue('file:///cache/x');
    await readableUri('assets_templates_cards_post_cull');
    await readableUri('assets_templates_paper_doll_2');
    expect(mockCtor.mock.calls.map(([d]) => d.type)).toEqual(['webp', 'png']);
  });

  it('uses jpg for a resource name the catalogue does not know', async () => {
    mockDownload.mockResolvedValue('file:///cache/y.jpg');
    await readableUri('assets_something_else');
    expect(mockCtor).toHaveBeenCalledWith(expect.objectContaining({ type: 'jpg', uri: 'assets_something_else' }));
  });

  it('also copies the file:///android_res/ form', async () => {
    mockDownload.mockResolvedValue('file:///cache/ExponentAsset-abc.jpg');
    await expect(readableUri('file:///android_res/drawable/reference_a.jpg')).resolves.toBe(
      'file:///cache/ExponentAsset-abc.jpg',
    );
  });

  it('falls back to the original address if the copy reports no file', async () => {
    mockDownload.mockResolvedValue(null);
    await expect(readableUri('assets_templates_post_cull')).resolves.toBe('assets_templates_post_cull');
  });

  it('lets a failed copy surface as an error', async () => {
    mockDownload.mockRejectedValue(new Error('Unable to download asset'));
    await expect(readableUri('assets_templates_post_cull')).rejects.toThrow('Unable to download asset');
  });
});

describe('withTimeout', () => {
  afterEach(() => jest.useRealTimers());

  it('passes through a result that arrives in time', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 1000)).resolves.toBe('ok');
  });

  it('passes through the underlying error unchanged', async () => {
    const boom = new Error('boom');
    await expect(withTimeout(Promise.reject(boom), 1000)).rejects.toBe(boom);
  });

  it('turns a read that never answers into the retryable timeout failure', async () => {
    jest.useFakeTimers();
    const pending = withTimeout(new Promise<string>(() => undefined));
    const caught = pending.catch((e) => e);
    jest.advanceTimersByTime(LOCAL_READ_TIMEOUT_MS);
    const error = await caught;
    expect(error).toBeInstanceOf(AiServiceError);
    expect(error.kind).toBe('timeout');
    expect(error.retryable).toBe(true);
    expect(error.creditConsumed).toBe(false);
  });
});
