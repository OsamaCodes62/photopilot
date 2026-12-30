import { computeExportLayout } from '../exportGeometry';

describe('computeExportLayout', () => {
  it('exports the whole image at its own size when nothing is cropped or turned', () => {
    expect(computeExportLayout({ imageWidth: 4032, imageHeight: 3024, crop: null, rotate: 0 })).toEqual({
      srcX: 0,
      srcY: 0,
      srcWidth: 4032,
      srcHeight: 3024,
      outWidth: 4032,
      outHeight: 3024,
    });
  });

  it('swaps the output axes on a quarter turn and leaves them alone on a half turn', () => {
    const base = { imageWidth: 4000, imageHeight: 3000, crop: null };
    expect(computeExportLayout({ ...base, rotate: 90 })).toMatchObject({ outWidth: 3000, outHeight: 4000 });
    expect(computeExportLayout({ ...base, rotate: 270 })).toMatchObject({ outWidth: 3000, outHeight: 4000 });
    expect(computeExportLayout({ ...base, rotate: 180 })).toMatchObject({ outWidth: 4000, outHeight: 3000 });
  });

  it('turns a normalised crop into source pixels', () => {
    expect(
      computeExportLayout({
        imageWidth: 1000,
        imageHeight: 800,
        crop: { x: 0.1, y: 0.25, width: 0.5, height: 0.5 },
        rotate: 0,
      })
    ).toEqual({ srcX: 100, srcY: 200, srcWidth: 500, srcHeight: 400, outWidth: 500, outHeight: 400 });
  });

  it('applies the crop before the turn, so a cropped quarter-turned export is the crop on its side', () => {
    expect(
      computeExportLayout({
        imageWidth: 1000,
        imageHeight: 1000,
        crop: { x: 0, y: 0, width: 1, height: 0.5 },
        rotate: 90,
      })
    ).toMatchObject({ srcWidth: 1000, srcHeight: 500, outWidth: 500, outHeight: 1000 });
  });

  it('never reads outside the image, whatever the crop claims', () => {
    const layout = computeExportLayout({
      imageWidth: 1000,
      imageHeight: 1000,
      crop: { x: 0.8, y: 0.9, width: 0.5, height: 0.4 },
      rotate: 0,
    });
    expect(layout.srcX + layout.srcWidth).toBeLessThanOrEqual(1000);
    expect(layout.srcY + layout.srcHeight).toBeLessThanOrEqual(1000);
    expect(layout.srcWidth).toBe(200);
    expect(layout.srcHeight).toBe(100);
  });

  it('clamps a negative or over-sized crop rather than producing a negative rect', () => {
    const layout = computeExportLayout({
      imageWidth: 640,
      imageHeight: 480,
      crop: { x: -0.5, y: 2, width: 4, height: 4 },
      rotate: 0,
    });
    expect(layout.srcX).toBe(0);
    expect(layout.srcWidth).toBe(640);
    // y clamps to the bottom edge, leaving the minimum one-pixel row rather
    // than a zero-height surface Skia would refuse to make.
    expect(layout.srcY).toBe(480);
    expect(layout.srcHeight).toBe(1);
  });

  it('always produces a surface with at least one pixel on each side', () => {
    const layout = computeExportLayout({
      imageWidth: 4,
      imageHeight: 4,
      crop: { x: 0, y: 0, width: 0.01, height: 0.01 },
      rotate: 90,
    });
    expect(layout.outWidth).toBeGreaterThanOrEqual(1);
    expect(layout.outHeight).toBeGreaterThanOrEqual(1);
  });
});
