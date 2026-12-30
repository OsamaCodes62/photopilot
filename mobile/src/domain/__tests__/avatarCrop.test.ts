import { avatarCrop, initialAvatarRect, pixelCropFromRect } from '../avatarCrop';

describe('avatarCrop', () => {
  it('centres the square on a wide photo', () => {
    expect(avatarCrop(1200, 900)).toEqual({ originX: 150, originY: 0, width: 900, height: 900 });
  });

  it('leaves a square photo alone', () => {
    expect(avatarCrop(512, 512, 'portrait')).toEqual({ originX: 0, originY: 0, width: 512, height: 512 });
  });

  it('lifts the square towards the face on a tall portrait', () => {
    const crop = avatarCrop(900, 1200, 'portrait');
    expect(crop.width).toBe(900);
    // Centred it would start at 150; the portrait rule starts it higher.
    expect(crop.originY).toBeLessThan(150);
    expect(crop.originY).toBeGreaterThanOrEqual(0);
  });

  it('never cuts outside the picture', () => {
    const crop = avatarCrop(100, 1000, 'portrait');
    expect(crop.originY + crop.height).toBeLessThanOrEqual(1000);
    expect(crop.originY).toBeGreaterThanOrEqual(0);
  });
});

describe('pixelCropFromRect', () => {
  it('turns the framed window into a square inside the picture', () => {
    expect(pixelCropFromRect({ x: 0.25, y: 0.1, width: 0.5, height: 0.375 }, 1200, 1600)).toEqual({
      originX: 300,
      originY: 160,
      width: 600,
      height: 600,
    });
  });

  it('never reaches past an edge, even from a window that rounds outside it', () => {
    const crop = pixelCropFromRect({ x: 0.6000001, y: 0.7, width: 0.4, height: 0.3 }, 1000, 1000);
    expect(crop.originX + crop.width).toBeLessThanOrEqual(1000);
    expect(crop.originY + crop.height).toBeLessThanOrEqual(1000);
    expect(crop.width).toBe(crop.height);
  });
});

describe('initialAvatarRect', () => {
  it('round-trips through pixels to the portrait crop', () => {
    const rect = initialAvatarRect(900, 1200, 'portrait');
    expect(pixelCropFromRect(rect, 900, 1200)).toEqual(avatarCrop(900, 1200, 'portrait'));
  });
});
