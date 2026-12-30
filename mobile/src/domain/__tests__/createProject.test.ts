import { extensionFromUri, mimeTypeForExtension } from '../createProject';

describe('extensionFromUri', () => {
  it('reads a simple file extension', () => {
    expect(extensionFromUri('file:///var/mobile/photo.jpg')).toBe('jpg');
  });

  it('lowercases the extension', () => {
    expect(extensionFromUri('file:///var/mobile/photo.JPG')).toBe('jpg');
  });

  it('strips a query string before reading the extension — content:// URIs on Android carry one', () => {
    expect(extensionFromUri('content://media/external/images/media/photo.png?param=1')).toBe('png');
  });

  it('falls back to jpg when there is no recognisable extension', () => {
    expect(extensionFromUri('content://media/external/images/media/123')).toBe('jpg');
  });
});

describe('mimeTypeForExtension', () => {
  it('maps png to image/png', () => {
    expect(mimeTypeForExtension('png')).toBe('image/png');
  });

  it('maps jpg/jpeg to image/jpeg', () => {
    expect(mimeTypeForExtension('jpg')).toBe('image/jpeg');
    expect(mimeTypeForExtension('jpeg')).toBe('image/jpeg');
  });

  // heic/avif/etc. never reach this function directly — createProject.ts's
  // toStorableImage re-encodes anything that isn't already jpg/jpeg/png to
  // JPEG first (Step 31: Skia's stock build has no HEIC/AVIF codec, and
  // every processing path in this app goes through Skia), so this function
  // only ever sees an extension that's already storable as-is.
});
