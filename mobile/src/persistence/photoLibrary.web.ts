// mobile/src/persistence/photoLibrary.web.ts
//
// There is no photo library on the web. The closest honest equivalent is a
// download, which is what PhotoLab's own features/export/exportService.web.ts
// does, and it needs no permission — so `requestPermissionsAsync` has no
// counterpart here and the result is always granted-or-failed.
//
// The copy still says "Saved to Photos"/"Saved to Gallery" on their own
// platforms; on web it says what actually happened.
export type SaveFailure = 'permission' | 'space' | 'failed';
export type SaveResult = { ok: true } | { ok: false; reason: SaveFailure };

export function classifySaveError(error: unknown): SaveFailure {
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (message.includes('quota') || message.includes('space')) return 'space';
  return 'failed';
}

export const savedToLibraryToast = 'Saved to your downloads';
export const saveActionLabel = 'Download photo';

export function saveFailureToast(reason: SaveFailure): string {
  if (reason === 'space') return 'Not enough space to save';
  return "Couldn't save the photo";
}

export async function saveToPhotoLibrary(uri: string): Promise<SaveResult> {
  try {
    const link = document.createElement('a');
    link.href = uri;
    link.download = `PhotoPilot_${Date.now()}.jpg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: classifySaveError(error) };
  }
}
