// mobile/src/persistence/thumbnails.ts
//
// THREE derivatives — ADR-003 §C6 A1, which amends §C2 row 6's original two.
// Row 6 settled a conflict across three other plan documents (some claimed
// three sizes: 44x58 rail, 44x56 history, 3:4 cards) and landed on `thumb`
// and `card`. Neither is a RENDERING size: sized for the rail and for project
// cards, they left the photo stage with nothing to draw but the
// full-resolution file. `stage` is the third, sized for the box it is
// actually drawn into. PhotoLab has NONE of these: it sets `thumbnailUri:
// destFile.uri`, literally the full-resolution file, so every grid decodes
// full-res JPEGs — see plan/04-data-model.md §9.1.
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

export const THUMB_LONG_EDGE = 192; // rail/history tiles
export const THUMB_QUALITY = 0.7;
export const CARD_LONG_EDGE = 640; // project cards, result thumbnails
export const CARD_QUALITY = 0.82;
/** The photo stage. The box is at most ~373x560pt, which is ~1120x1680px at
 *  3x, so 1800 covers it at native density with headroom for a taller box on
 *  a larger phone. NOT a size anything leaves the app at — Save, Share and
 *  Export read the original (ADR-003 §C6 A1). */
export const STAGE_LONG_EDGE = 1800;
/** Higher than `card`: this one is looked at full-screen, and the whole
 *  point of the tier is that it is indistinguishable from the original at
 *  1x. The file is a few hundred KB either way. */
export const STAGE_QUALITY = 0.92;

export interface Derivative {
  uri: string;
  width: number;
  height: number;
}

async function resizeLongEdge(
  sourceUri: string,
  longEdge: number,
  quality: number,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Derivative> {
  const landscape = sourceWidth >= sourceHeight;
  const result = await manipulateAsync(
    sourceUri,
    [{ resize: landscape ? { width: longEdge } : { height: longEdge } }],
    { compress: quality, format: SaveFormat.JPEG },
  );
  return { uri: result.uri, width: result.width, height: result.height };
}

export async function generateThumb(
  sourceUri: string,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Derivative> {
  return resizeLongEdge(sourceUri, THUMB_LONG_EDGE, THUMB_QUALITY, sourceWidth, sourceHeight);
}

export async function generateStage(
  sourceUri: string,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Derivative> {
  // A source already smaller than the target is passed through rather than
  // UPSCALED into a bigger file that carries no more detail. An AI version
  // comes back at whatever the provider returns, which is often under 1800.
  if (Math.max(sourceWidth, sourceHeight) <= STAGE_LONG_EDGE) {
    return { uri: sourceUri, width: sourceWidth, height: sourceHeight };
  }
  return resizeLongEdge(sourceUri, STAGE_LONG_EDGE, STAGE_QUALITY, sourceWidth, sourceHeight);
}

export async function generateCard(
  sourceUri: string,
  sourceWidth: number,
  sourceHeight: number,
): Promise<Derivative> {
  return resizeLongEdge(sourceUri, CARD_LONG_EDGE, CARD_QUALITY, sourceWidth, sourceHeight);
}

/** Every derivative for a version, generated once at write time. */
export async function generateDerivatives(
  sourceUri: string,
  sourceWidth: number,
  sourceHeight: number,
): Promise<{ thumb: Derivative; card: Derivative; stage: Derivative }> {
  const [thumb, card, stage] = await Promise.all([
    generateThumb(sourceUri, sourceWidth, sourceHeight),
    generateCard(sourceUri, sourceWidth, sourceHeight),
    generateStage(sourceUri, sourceWidth, sourceHeight),
  ]);
  return { thumb, card, stage };
}
