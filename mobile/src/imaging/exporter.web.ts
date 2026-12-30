// mobile/src/imaging/exporter.web.ts
//
// The web half of imaging/exporter.ts — same contract, same composition
// order, no Skia and no expo-file-system (neither `Directory` nor `File` has
// a web implementation). A 2D canvas does the crop, the quarter turn and the
// mirror; the colour matrix is applied over the pixels directly rather than
// through `ctx.filter`, because rendering/webCanvas.web.ts's CSS-filter
// approximation is a preview convenience and the file that leaves the app
// should carry the same matrix the native path bakes.
//
// The result is an object URL, not a path. Nothing on the web platform can
// hand bytes to a photo library, so persistence/photoLibrary.web.ts turns it
// into a download instead.
import { buildColorMatrix } from '../rendering/colorMatrix';
import { toAdjustmentValues } from '../domain/adjustAdapter';
import { activeVersion, adjustmentsAreNeutral } from '../domain/selectors';
import { resolveProjectPath } from '../persistence/projectFiles';
import { loadHTMLImage } from '../rendering/webCanvas.web';
import type { Project } from '../domain/types';
import { computeExportLayout } from './exportGeometry';

const JPEG_QUALITY = 0.92;

export interface ExportedFile {
  uri: string;
  width: number;
  height: number;
}

export function discardExport(uri: string): void {
  try {
    if (uri.startsWith('blob:')) URL.revokeObjectURL(uri);
  } catch {
    // Revoking twice is harmless and so is failing to.
  }
}

/** matrix is the 4x5 row-major array Skia's ColorMatrix takes: each output
 *  channel is a weighted sum of the four input channels plus a constant, with
 *  every value in 0..1 (rendering/colorMatrix.ts's own note on the 5th column
 *  being normalised rather than 8-bit). */
function applyColorMatrix(data: Uint8ClampedArray, matrix: number[]): void {
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const a = data[i + 3] / 255;
    data[i] = (matrix[0] * r + matrix[1] * g + matrix[2] * b + matrix[3] * a + matrix[4]) * 255;
    data[i + 1] = (matrix[5] * r + matrix[6] * g + matrix[7] * b + matrix[8] * a + matrix[9]) * 255;
    data[i + 2] = (matrix[10] * r + matrix[11] * g + matrix[12] * b + matrix[13] * a + matrix[14]) * 255;
    data[i + 3] = (matrix[15] * r + matrix[16] * g + matrix[17] * b + matrix[18] * a + matrix[19]) * 255;
  }
}

async function canvasToObjectUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error('Failed to encode the export'))),
      'image/jpeg',
      JPEG_QUALITY
    );
  });
}

export async function exportActiveVersion(project: Project): Promise<ExportedFile> {
  const version = activeVersion(project);
  const sourceUri = resolveProjectPath(project.id, version.path);
  const { rotate, flipH, flipV, crop } = project.geometry;
  const image = await loadHTMLImage(sourceUri);

  const layout = computeExportLayout({
    imageWidth: image.naturalWidth,
    imageHeight: image.naturalHeight,
    crop,
    rotate,
  });

  const canvas = document.createElement('canvas');
  canvas.width = layout.outWidth;
  canvas.height = layout.outHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas not supported');

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  // Same order as the native path: translate, turn, mirror, draw centred —
  // the mirror is innermost so it happens in the photo's own frame.
  ctx.translate(layout.outWidth / 2, layout.outHeight / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(
    image,
    layout.srcX,
    layout.srcY,
    layout.srcWidth,
    layout.srcHeight,
    -layout.srcWidth / 2,
    -layout.srcHeight / 2,
    layout.srcWidth,
    layout.srcHeight
  );
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  if (!adjustmentsAreNeutral(project.adjustments, rotate, flipH, crop !== null, flipV)) {
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyColorMatrix(pixels.data, buildColorMatrix(toAdjustmentValues({ ...project.adjustments, sharpness: 0 })));
    ctx.putImageData(pixels, 0, 0);
  }

  return { uri: await canvasToObjectUrl(canvas), width: layout.outWidth, height: layout.outHeight };
}
