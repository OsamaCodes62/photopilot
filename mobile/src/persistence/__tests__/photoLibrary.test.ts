import { classifySaveError, saveFailureToast } from '../photoLibrary';

describe('classifySaveError', () => {
  it('separates a full disk from a generic failure', () => {
    // The exact string expo-media-library's Android path throws —
    // CreateAsset.kt's writeFileContentsToAsset.
    expect(classifySaveError(new Error('Could not save file to content://x Not enough space.'))).toBe('space');
    expect(classifySaveError(new Error('ENOSPC: no space left on device'))).toBe('space');
  });

  it('recognises a permission failure that arrived as a throw rather than a status', () => {
    expect(classifySaveError(new Error('Missing MEDIA_LIBRARY permissions.'))).toBe('permission');
    expect(classifySaveError(new Error('Access denied'))).toBe('permission');
  });

  it('falls back to a plain failure for anything it cannot name', () => {
    expect(classifySaveError(new Error('Failed to decode image'))).toBe('failed');
    expect(classifySaveError(undefined)).toBe('failed');
    expect(classifySaveError('something odd')).toBe('failed');
  });
});

describe('saveFailureToast', () => {
  it('gives every failure a line the user can act on, or at least understand', () => {
    expect(saveFailureToast('permission')).toBe('Allow photo access in Settings to save');
    expect(saveFailureToast('space')).toBe('Not enough space to save');
    expect(saveFailureToast('failed')).toBe("Couldn't save the photo");
  });
});
