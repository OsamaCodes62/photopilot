// mobile/src/persistence/__tests__/thumbnails.test.ts
import { manipulateAsync } from 'expo-image-manipulator';
import {
  CARD_LONG_EDGE,
  STAGE_LONG_EDGE,
  THUMB_LONG_EDGE,
  generateDerivatives,
  generateStage,
} from '../thumbnails';

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(),
  SaveFormat: { JPEG: 'jpeg' },
}));

const mockManipulate = manipulateAsync as jest.MockedFunction<typeof manipulateAsync>;

type Resize = { resize: { width?: number; height?: number } };

/** The resize action of the nth manipulateAsync call. */
const resizeOf = (call: number): Resize['resize'] =>
  (mockManipulate.mock.calls[call]![1]![0] as Resize).resize;

beforeEach(() => {
  mockManipulate.mockReset();
  mockManipulate.mockImplementation(async (uri, actions) => {
    const { resize } = actions![0] as Resize;
    return { uri: `${uri}.resized`, width: resize.width ?? 0, height: resize.height ?? 0 } as never;
  });
});

describe('generateDerivatives', () => {
  it('produces all THREE tiers — ADR-003 §C6 A1 amends row 6 from two', async () => {
    const out = await generateDerivatives('file:///a.jpg', 4032, 3024);
    expect(Object.keys(out).sort()).toEqual(['card', 'stage', 'thumb']);
  });

  it('sizes each tier by its LONG edge, landscape on width and portrait on height', async () => {
    await generateDerivatives('file:///portrait.jpg', 3024, 4032);
    const resizes = mockManipulate.mock.calls.map((_, i) => resizeOf(i));
    // Portrait source: the long edge is the height, so nothing constrains width.
    expect(resizes.every((r) => r.width === undefined)).toBe(true);
    expect(resizes.map((r) => r.height).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([
      THUMB_LONG_EDGE,
      CARD_LONG_EDGE,
      STAGE_LONG_EDGE,
    ]);
  });
});

describe('generateStage', () => {
  it('passes a source that is ALREADY smaller straight through, rather than upscaling it', async () => {
    // An AI version comes back at whatever the provider returns, often under
    // 1800. Upscaling would write a bigger file carrying no more detail, and
    // then cost more to decode than the original it came from.
    const out = await generateStage('file:///small.jpg', 1024, 768);
    expect(out).toEqual({ uri: 'file:///small.jpg', width: 1024, height: 768 });
    expect(mockManipulate).not.toHaveBeenCalled();
  });

  it('resizes a source larger than the target', async () => {
    await generateStage('file:///big.jpg', 4032, 3024);
    expect(mockManipulate).toHaveBeenCalledTimes(1);
    expect(resizeOf(0).width).toBe(STAGE_LONG_EDGE);
  });

  it('treats a source exactly at the target as already small enough', async () => {
    await generateStage('file:///exact.jpg', STAGE_LONG_EDGE, 1200);
    expect(mockManipulate).not.toHaveBeenCalled();
  });
});
