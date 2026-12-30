// mobile/src/imaging/exporter.ts
//
// The file that leaves the app. One function, one job: turn the version the
// user is looking at, plus the project's live adjustments and geometry, into
// a single finished image in the cache, ready to hand to the photo library
// or a share sheet.
//
// Reads `version.path` — the FULL-RESOLUTION master — never `stagePath`.
// domain/selectors.ts's stageRelativePath says so in its own header, and
// ADR-003 §C6 A1 is the rule it implements: the stage tier is a rendering
// derivative at 1800px and must never become the thing that leaves the app.
// This is one of only two call sites allowed to touch full resolution; the
// photo stage is the other.
//
// What is baked, and what deliberately is not:
//
//   crop / rotate / flip  baked, from project.geometry
//   the colour matrix     baked, the same buildColorMatrix() the stage draws
//   sharpness             NOT baked
//
// Sharpness is the odd one out because no preview applies it either —
// imaging/adjustFilter.ts builds the convolution, and BeforeAfterSlider.tsx's
// header records that there is no declarative way to attach it in this Skia
// version, so nothing draws it today. Baking it only at export would make the
// saved file sharper than the photo the user was looking at when they pressed
// Save, which is the one property this function must not have. When the stage
// gains the filter, this gains it in the same commit.
//
// No watermark, and no quality tiers. plan/07-milestone-3-commercial.md §2.6
// puts the free-tier mark in the SERVER's export derivation — "a patched
// client omits it ... client-side enforcement of a paid feature is not
// enforcement" — so there is deliberately nothing here for a future
// entitlement check to hang off.
//
// Not unit tested past exportGeometry.ts: jest-expo's Skia mock has no loaded
// CanvasKit WASM (see BeforeAfterSlider.tsx's header), so this file cannot be
// imported in Jest at all. The math it stands on is tested; the pixels are an
// on-device check.
import { ImageFormat, Skia } from '@shopify/react-native-skia';
import { Directory, File, Paths } from 'expo-file-system';
import { buildColorMatrix } from '../rendering/colorMatrix';
import { toAdjustmentValues } from '../domain/adjustAdapter';
import { activeVersion, adjustmentsAreNeutral } from '../domain/selectors';
import { resolveProjectPath } from '../persistence/projectFiles';
import { loadSkiaImage } from '../processing/skiaFilters';
import type { Project } from '../domain/types';
import { computeExportLayout } from './exportGeometry';

/** plan/07-milestone-3-commercial.md §1.6's full tier. */
const JPEG_QUALITY = 92;

export interface ExportedFile {
  uri: string;
  width: number;
  height: number;
}

/** The cache, not the project directory. An export is a transient duplicate
 *  of pixels the project already owns: once the photo library has it, the
 *  camera roll holds the canonical copy and this one is litter. The OS may
 *  purge it at any time, which is exactly right for a file nothing has
 *  claimed. */
function exportDir(): Directory {
  const dir = new Directory(Paths.cache, 'photopilot-exports');
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

/** The gallery shows this string. On Android it becomes the asset's
 *  MediaStore DISPLAY_NAME verbatim (expo-media-library's CreateAsset.kt
 *  copies `mUri.lastPathSegment` into it), so `export-<uuid>.jpg` would be
 *  what the user sees under their photo forever. Seconds are in it because
 *  two saves of two versions in the same minute must not collide. */
function exportFileName(ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(
    d.getMinutes()
  )}${pad(d.getSeconds())}`;
  return `PhotoPilot_${stamp}.${ext}`;
}

function freshExportFile(ext: string): File {
  const file = new File(exportDir(), exportFileName(ext));
  if (file.exists) file.delete();
  return file;
}

/** Called once the save (or share) has finished with the file. Safe to call
 *  with any uri — a no-op for anything that is not one of ours, and never
 *  throws, because failing to tidy up is not a failed save.
 *
 *  This deletes OUR cache copy only. On Android `createAssetAsync` streams
 *  the bytes into a new MediaStore entry before returning (CreateAsset.kt's
 *  writeFileContentsToAsset / safeCopyFile), so the saved photo does not
 *  point at this file — ADR-003 §C5's warning about `copy: false` deleting
 *  the user's photo is about moving an already-created ASSET between albums,
 *  which is a MediaStore-side move and never touches the cache. */
export function discardExport(uri: string): void {
  try {
    if (!uri.includes('photopilot-exports')) return;
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // The OS will purge the cache directory on its own schedule.
  }
}

/** The finished image for the version currently on screen. */
export async function exportActiveVersion(project: Project): Promise<ExportedFile> {
  const version = activeVersion(project);
  const sourceUri = resolveProjectPath(project.id, version.path);
  const { rotate, flipH, flipV, crop } = project.geometry;

  // Nothing to bake: hand over a byte-identical copy of the master rather
  // than decoding 12 megapixels and re-encoding them at q92, which costs a
  // second and some generation loss to produce the same photograph.
  if (adjustmentsAreNeutral(project.adjustments, rotate, flipH, crop !== null, flipV)) {
    const ext = version.mimeType === 'image/png' ? 'png' : 'jpg';
    const dest = freshExportFile(ext);
    new File(sourceUri).copy(dest);
    return { uri: dest.uri, width: version.width, height: version.height };
  }

  const image = await loadSkiaImage(sourceUri);
  const layout = computeExportLayout({
    imageWidth: image.width(),
    imageHeight: image.height(),
    crop,
    rotate,
  });

  const surface = Skia.Surface.Make(layout.outWidth, layout.outHeight);
  if (!surface) throw new Error('Failed to create the export surface');
  const canvas = surface.getCanvas();
  canvas.clear(Skia.Color('black'));

  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setColorFilter(
    Skia.ColorFilter.MakeMatrix(
      buildColorMatrix(toAdjustmentValues({ ...project.adjustments, sharpness: 0 }))
    )
  );

  // The same composition order the stage draws, read outside-in: the photo is
  // mirrored in its OWN frame (BeforeAfterSlider.tsx's inner <Group
  // transform={[{scaleX}, {scaleY}]}>), and the card it sits on is what turns
  // (that component's `cardStyle` rotation). Canvas transforms apply to the
  // geometry in reverse order of the calls, so scale-then-rotate here is
  // flip-inside-turn there. Getting the two the other way round mirrors the
  // wrong axis on every 90° and 270° photo and on nothing else, which is a
  // bug that hides until someone rotates AND flips.
  canvas.save();
  canvas.translate(layout.outWidth / 2, layout.outHeight / 2);
  canvas.rotate(rotate, 0, 0);
  canvas.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  canvas.drawImageRect(
    image,
    Skia.XYWHRect(layout.srcX, layout.srcY, layout.srcWidth, layout.srcHeight),
    Skia.XYWHRect(-layout.srcWidth / 2, -layout.srcHeight / 2, layout.srcWidth, layout.srcHeight),
    paint
  );
  canvas.restore();

  const bytes = surface.makeImageSnapshot().encodeToBytes(ImageFormat.JPEG, JPEG_QUALITY);
  const dest = freshExportFile('jpg');
  dest.create();
  dest.write(bytes);

  return { uri: dest.uri, width: layout.outWidth, height: layout.outHeight };
}
