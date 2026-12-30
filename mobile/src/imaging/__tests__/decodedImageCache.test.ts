// mobile/src/imaging/__tests__/decodedImageCache.test.ts
import {
  clearDecodedImageCache,
  decodeImage,
  decodedImageCacheSize,
  getCachedImage,
  warmImages,
} from '../decodedImageCache';
import { loadSkiaImage } from '../../processing/skiaFilters';

jest.mock('../../processing/skiaFilters', () => ({
  loadSkiaImage: jest.fn(),
}));

const mockLoad = loadSkiaImage as jest.MockedFunction<typeof loadSkiaImage>;

// A stand-in for SkImage — nothing here touches the real thing, and
// jest-expo's Skia mock cannot decode pixels anyway (see renderGoldenHour.ts).
const fakeImage = (id: string) => ({ id }) as unknown as Awaited<ReturnType<typeof loadSkiaImage>>;

beforeEach(() => {
  clearDecodedImageCache();
  mockLoad.mockReset();
  mockLoad.mockImplementation(async (uri: string) => fakeImage(uri));
});

describe('decodeImage', () => {
  it('decodes once and serves every later ask from the cache', async () => {
    await decodeImage('file:///a.jpg');
    await decodeImage('file:///a.jpg');
    await decodeImage('file:///a.jpg');
    expect(mockLoad).toHaveBeenCalledTimes(1);
  });

  it('makes the second ask SYNCHRONOUS — the whole point, since a render cannot await', () => {
    return decodeImage('file:///a.jpg').then(() => {
      expect(getCachedImage('file:///a.jpg')).not.toBeNull();
    });
  });

  it('shares one decode between callers that ask in the same frame', async () => {
    // The result screen asks for `before` and `after` together, and on the
    // original they are the same file.
    const [a, b] = await Promise.all([decodeImage('file:///same.jpg'), decodeImage('file:///same.jpg')]);
    expect(mockLoad).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('resolves null on a failed decode and does NOT cache it, so a transient failure is retried', async () => {
    mockLoad.mockRejectedValueOnce(new Error('file still being written'));
    expect(await decodeImage('file:///new.jpg')).toBeNull();
    expect(getCachedImage('file:///new.jpg')).toBeNull();

    expect(await decodeImage('file:///new.jpg')).not.toBeNull();
    expect(mockLoad).toHaveBeenCalledTimes(2);
  });
});

describe('bounding', () => {
  // A decoded image is ~width*height*4 bytes and a project's version count is
  // unbounded, so this cache must not be.
  it('evicts beyond its capacity', async () => {
    for (let i = 0; i < 10; i += 1) await decodeImage(`file:///v${i}.jpg`);
    expect(decodedImageCacheSize()).toBeLessThanOrEqual(6);
  });

  it('evicts the LEAST RECENTLY USED, not the oldest inserted', async () => {
    for (let i = 0; i < 6; i += 1) await decodeImage(`file:///v${i}.jpg`);
    // Touch the oldest, which should now outrank v1.
    expect(getCachedImage('file:///v0.jpg')).not.toBeNull();
    await decodeImage('file:///v6.jpg');

    expect(getCachedImage('file:///v0.jpg')).not.toBeNull();
    expect(getCachedImage('file:///v1.jpg')).toBeNull();
  });
});

describe('warmImages', () => {
  it('decodes everything that is not already cached', async () => {
    await warmImages(['file:///a.jpg', 'file:///b.jpg', 'file:///c.jpg']);
    expect(mockLoad).toHaveBeenCalledTimes(3);
    expect(getCachedImage('file:///b.jpg')).not.toBeNull();
  });

  it('skips what is already there rather than re-decoding it', async () => {
    await decodeImage('file:///a.jpg');
    mockLoad.mockClear();
    await warmImages(['file:///a.jpg', 'file:///b.jpg']);
    expect(mockLoad).toHaveBeenCalledTimes(1);
  });

  it('survives a file that cannot be decoded, so one bad version does not stop the warm', async () => {
    mockLoad.mockRejectedValueOnce(new Error('nope'));
    await expect(warmImages(['file:///bad.jpg', 'file:///good.jpg'])).resolves.toBeUndefined();
    expect(getCachedImage('file:///good.jpg')).not.toBeNull();
  });

  it('decodes in the order given, so the caller can put the likeliest next tap first', async () => {
    await warmImages(['file:///c.jpg', 'file:///a.jpg', 'file:///b.jpg']);
    expect(mockLoad.mock.calls.map((c) => c[0])).toEqual([
      'file:///c.jpg',
      'file:///a.jpg',
      'file:///b.jpg',
    ]);
  });

  it('lets a second call REPLACE the queue — a rail tap re-prioritises what is left', async () => {
    // One decode in flight, three still queued behind it.
    const first = warmImages(['file:///v0.jpg', 'file:///v1.jpg', 'file:///v2.jpg', 'file:///v3.jpg']);
    // The user taps v3, so the screen asks again with v3 nearest.
    const second = warmImages(['file:///v3.jpg', 'file:///v2.jpg', 'file:///v1.jpg', 'file:///v0.jpg']);
    await Promise.all([first, second]);

    const order = mockLoad.mock.calls.map((c) => c[0]);
    // v0 was already in flight when the second call landed and cannot be
    // un-started; what matters is that v3 came next rather than last.
    expect(order[0]).toBe('file:///v0.jpg');
    expect(order[1]).toBe('file:///v3.jpg');
    // And exactly one decode per uri: no second loop running alongside.
    expect(new Set(order).size).toBe(order.length);
  });

  it('does not strand a queue handed over just as the previous one drained', async () => {
    await warmImages(['file:///a.jpg']);
    await warmImages(['file:///b.jpg']);
    expect(getCachedImage('file:///b.jpg')).not.toBeNull();
  });
});
