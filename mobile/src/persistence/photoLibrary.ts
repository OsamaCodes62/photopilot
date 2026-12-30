// mobile/src/persistence/photoLibrary.ts
//
// The OS photo library — the one place this app writes to that it does not
// own. Sibling of projectFiles.ts (which owns everything under
// <documents>/photopilot/) for the same reason that file exists: one module
// owns every write, so the rules below are enforced in one place rather than
// remembered at each call site.
//
// plan/07-milestone-3-commercial.md §2.3 and §2.4 are the specification.
// Three things in here are not obvious and each costs an afternoon if missed.
//
// 1. `requestPermissionsAsync(true)` — WRITE-ONLY. PhotoLab's
//    features/export/exportService.ts:7 calls it with no argument, which asks
//    iOS for full library READ access in order to save one file: a worse
//    prompt, a worse App Privacy answer, and a review question nobody wants.
//    With writeOnly, NSPhotoLibraryAddUsageDescription alone covers it —
//    app.json already has it. The import path's own prompt is separate and
//    unaffected.
//
// 2. iOS uses `saveToLibraryAsync`, Android uses `createAssetAsync`.
//    saveToLibraryAsync works under the add-only grant and returns nothing,
//    which is all iOS needs. Android needs the returned Asset to put the
//    photo in `Pictures/PhotoPilot` (README's Android deltas), which
//    saveToLibraryAsync cannot do — it drops the file in the default bucket.
//
// 3. The file must have an extension, on both APIs, and on Android must be a
//    real `file:///` path. imaging/exporter.ts writes `PhotoPilot_<stamp>.jpg`
//    into the cache, so both hold.
import { Platform } from 'react-native';
import * as MediaLibrary from 'expo-media-library';

const ALBUM = 'PhotoPilot';

export type SaveFailure = 'permission' | 'space' | 'failed';
export type SaveResult = { ok: true } | { ok: false; reason: SaveFailure };

/** Pure, so the mapping from a native error to a piece of user-facing copy is
 *  testable without a media library. `space` is worth separating from the
 *  generic failure because it is the one failure the user can actually do
 *  something about — expo-media-library's own Android path raises "Could not
 *  save file to <uri> Not enough space." (CreateAsset.kt), and iOS surfaces
 *  the POSIX ENOSPC text. */
export function classifySaveError(error: unknown): SaveFailure {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (message.includes('enospc') || message.includes('space') || message.includes('disk full')) {
    return 'space';
  }
  if (message.includes('permission') || message.includes('denied') || message.includes('not authorized')) {
    return 'permission';
  }
  return 'failed';
}

async function writeAsset(uri: string): Promise<void> {
  if (Platform.OS !== 'android') {
    await MediaLibrary.saveToLibraryAsync(uri);
    return;
  }

  // The asset is created exactly once, and its creation IS the save — if this
  // throws, nothing was written and the caller reports a failure.
  const asset = await MediaLibrary.createAssetAsync(uri);

  // Filing it under Pictures/PhotoPilot is a nicety on top of a save that has
  // already succeeded, and it needs library READ access that the write-only
  // grant above does not include. On Android 13+ the app does not even
  // declare that access (app.json `blockedPermissions`: READ_MEDIA_* is what
  // Play's photo-and-video policy refuses an app that only imports through
  // the system picker and saves), so there it always lands in the default
  // bucket — the save itself needs no permission on 13+. A photo in the default bucket is a saved
  // photo; a rejected save because an album could not be listed is not. So
  // this failure is swallowed deliberately, not by oversight.
  //
  // `copy: false` MOVES the asset rather than duplicating it — the default is
  // true and the expo docs warn that copied assets make getAssetsAsync return
  // duplicates, i.e. the user sees one save twice in their gallery. The move
  // is MediaStore-side and does not touch the cache file the caller still
  // owns and is about to delete.
  try {
    const album = await MediaLibrary.getAlbumAsync(ALBUM);
    if (album == null) {
      await MediaLibrary.createAlbumAsync(ALBUM, asset, false);
    } else {
      await MediaLibrary.addAssetsToAlbumAsync(asset, album, false);
    }
  } catch {
    // Saved, just not filed.
  }
}

/** Every string the save path can put on screen, in one place —
 *  plan/07-milestone-3-commercial.md §2.4 keeps the platform wording
 *  together for exactly this reason: "Photos" is Apple's word for the app and
 *  is wrong on Android, where the same place is the Gallery. §2.5's table
 *  owns the first three; the fourth is the fallback that table has no row for
 *  (a decode failure, a corrupt master, an out-of-memory bake), and it says
 *  what happened rather than naming a cause it cannot know. */
export const savedToLibraryToast = Platform.select({
  ios: 'Saved to Photos',
  default: 'Saved to Gallery',
}) as string;

/** The menu row that starts a save. The Result screen's own ember button
 *  says just "Save" — it sits under the photograph it will save, so the
 *  destination is the only thing worth spelling out and the design spells it
 *  out in the button's accessibility hint instead. A row in a list of six
 *  unrelated options has no such context and needs the full phrase. */
export const saveActionLabel = Platform.select({
  ios: 'Save to Photos',
  default: 'Save to Gallery',
}) as string;

export function saveFailureToast(reason: SaveFailure): string {
  switch (reason) {
    case 'permission':
      return 'Allow photo access in Settings to save';
    case 'space':
      return 'Not enough space to save';
    default:
      return "Couldn't save the photo";
  }
}

/** Writes an already-rendered local file to the user's photo library.
 *  Never throws: every outcome the UI has copy for comes back as a value. */
export async function saveToPhotoLibrary(uri: string): Promise<SaveResult> {
  try {
    const { status } = await MediaLibrary.requestPermissionsAsync(true);
    if (status !== 'granted') return { ok: false, reason: 'permission' };
  } catch (error) {
    return { ok: false, reason: classifySaveError(error) };
  }

  try {
    await writeAsset(uri);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: classifySaveError(error) };
  }
}
