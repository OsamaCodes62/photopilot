// mobile/src/domain/avatarCrop.ts
//
// The square a profile photo is cut from (Design/design_handoff_profile:
// "crop to a circle (face-centred)"). There is no face detector in this app,
// so "face-centred" is the portrait rule photographers use: a head sits in
// the upper part of a portrait frame, so a tall picture is cut with its
// square centred at 38% of the height rather than 50% — which on the
// template results (3:4 portraits) keeps the face in the circle instead of
// the chin and chest. A wide picture, and anything picked through the
// system's own square crop, is centred.

export interface CropRect {
  originX: number;
  originY: number;
  width: number;
  height: number;
}

export type CropBias = 'center' | 'portrait';

const PORTRAIT_FOCUS_Y = 0.38;

export function avatarCrop(width: number, height: number, bias: CropBias = 'center'): CropRect {
  const edge = Math.floor(Math.min(width, height));
  const originX = Math.floor((width - edge) / 2);
  let originY = Math.floor((height - edge) / 2);
  if (bias === 'portrait' && height > width) {
    originY = Math.round(height * PORTRAIT_FOCUS_Y - edge / 2);
    originY = Math.max(0, Math.min(originY, Math.floor(height - edge)));
  }
  return { originX, originY, width: edge, height: edge };
}

/** Where a normalised window — what the person framed in the avatar
 *  cropper — lands in pixels on a `width`×`height` image. Always a square
 *  (the frame is a circle), always inside the picture: the window is
 *  measured in floating point, and one pixel past the edge is an image
 *  manipulator error. */
export function pixelCropFromRect(
  rect: { x: number; y: number; width: number; height: number },
  width: number,
  height: number
): CropRect {
  const edge = Math.max(1, Math.floor(Math.min(rect.width * width, rect.height * height, width, height)));
  const originX = Math.min(Math.max(0, Math.round(rect.x * width)), width - edge);
  const originY = Math.min(Math.max(0, Math.round(rect.y * height)), height - edge);
  return { originX, originY, width: edge, height: edge };
}

/** The cropper's opening frame, as a normalised window: `avatarCrop`'s
 *  square, so a generated portrait opens on the face rather than the
 *  middle of the picture — a starting point the person then adjusts. */
export function initialAvatarRect(
  width: number,
  height: number,
  bias: CropBias = 'center'
): { x: number; y: number; width: number; height: number } {
  if (width <= 0 || height <= 0) return { x: 0, y: 0, width: 1, height: 1 };
  const crop = avatarCrop(width, height, bias);
  return { x: crop.originX / width, y: crop.originY / height, width: crop.width / width, height: crop.height / height };
}
