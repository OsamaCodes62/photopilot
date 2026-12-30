// mobile/src/imaging/useStickyImage.ts
//
// Decodes an image for a uri that CHANGES, without a gap on screen.
//
// Three behaviours, in the order they matter:
//
//  1. A cached image is returned SYNCHRONOUSLY, in the same render as the uri
//     change. Stepping back to a version you have already looked at — which
//     is most of what comparing versions is — updates on the same frame as
//     the tap, with no gap of any kind.
//  2. A uri that has never been decoded keeps the previous image on screen
//     while the decode runs, rather than going null. Skia's own useImage
//     reports null in that window, which is what made the result screen's
//     photo go BLACK for 50-150ms on every tap of the version rail.
//  3. Only the very first image, with nothing to fall back to, is null.
//
// Deliberately not Skia's useImage: that hook has no cache across sources, so
// it re-decodes a version every time you return to it, and a full-size decode
// measured 200-270ms. See decodedImageCache.ts.
import { useEffect, useRef, useState } from 'react';
import type { SkImage } from '@shopify/react-native-skia';
import { decodeImage, getCachedImage } from './decodedImageCache';

export function useStickyImage(uri: string | null | undefined): SkImage | null {
  // Seeded from the cache during the first render so a warm image never costs
  // even one frame of the wrong photo.
  const [decoded, setDecoded] = useState<SkImage | null>(() => (uri ? getCachedImage(uri) : null));
  const lastGood = useRef<SkImage | null>(decoded);

  useEffect(() => {
    if (!uri) return;
    const cached = getCachedImage(uri);
    if (cached) {
      setDecoded(cached);
      return;
    }
    let cancelled = false;
    decodeImage(uri).then((image) => {
      // The uri can change again while this decode is in flight — a fast
      // double tap on the rail — and the loser must not overwrite the winner.
      if (!cancelled && image) setDecoded(image);
    });
    return () => {
      cancelled = true;
    };
  }, [uri]);

  // A synchronous hit beats whatever state is holding: state updates land a
  // render late, and the whole point of the cache is not to wait a render.
  const immediate = uri ? getCachedImage(uri) : null;
  const current = immediate ?? decoded;
  if (current) lastGood.current = current;

  return current ?? lastGood.current;
}
