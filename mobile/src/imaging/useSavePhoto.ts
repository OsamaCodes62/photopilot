// mobile/src/imaging/useSavePhoto.ts
//
// The whole save flow behind one hook, because there are now two ways into
// it and there must not be two implementations of it: the Result screen's
// ember Save button, and the editor kebab's "Save to Photos" row — the path
// for someone who only ever cropped and adjusted and never ran a generation,
// who otherwise has no way to get their photograph out of the app at all.
//
// Bake, hand to the OS, tidy up. The exported file is deleted whatever
// happens: it is a full-resolution duplicate of pixels the project already
// owns, and once the camera roll has it, the camera roll holds the canonical
// copy (plan/07-milestone-3-commercial.md §2.3).
//
// The toast is fired here rather than returned to the caller, so both entry
// points report the same outcome in the same words. Callers that opened a
// sheet to get here must close it BEFORE calling — §2.5: "Do not show a
// toast over a sheet that is still animating out."
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  classifySaveError,
  saveFailureToast,
  savedToLibraryToast,
  saveToPhotoLibrary,
} from '../persistence/photoLibrary';
import { useToastStore } from '../state/toastStore';
import type { Project } from '../domain/types';
import { discardExport, exportActiveVersion } from './exporter';
import { adsConfigured, consumeDownloadReward, watchRewardedAd } from '../commerce/ads';
import { useEntitlementStore } from '../state/entitlementStore';

export interface SavePhoto {
  /** True from the press until the toast. The bake is a full-resolution
   *  decode, a Skia surface and a JPEG encode — hundreds of milliseconds on
   *  a 12MP photo — so the control that started it has to say so. */
  saving: boolean;
  save(project: Project | null): Promise<void>;
}

export function useSavePhoto(): SavePhoto {
  const [saving, setSaving] = useState(false);
  // The re-entry guard is a ref, not the state above: two taps inside one
  // frame both read the same stale `false` out of a state closure, and the
  // second one starts a second bake. A ref is written synchronously.
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = useCallback(async (project: Project | null) => {
    if (!project || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);

    let exportedUri: string | null = null;
    try {
      if (adsConfigured() && !useEntitlementStore.getState().subscribed) {
        let allowed = await consumeDownloadReward();
        if (!allowed) {
          const reward = await watchRewardedAd('download');
          allowed = reward.completed && await consumeDownloadReward();
        }
        if (!allowed) {
          useToastStore.getState().show('Ad reward is pending. Please try Save again shortly.', 'error');
          return;
        }
      }
      const exported = await exportActiveVersion(project);
      exportedUri = exported.uri;
      const result = await saveToPhotoLibrary(exported.uri);
      useToastStore
        .getState()
        .show(
          result.ok ? savedToLibraryToast : saveFailureToast(result.reason),
          result.ok ? 'success' : 'error'
        );
    } catch (error) {
      // Only the bake can land here — saveToPhotoLibrary returns its failures
      // as values rather than throwing.
      useToastStore.getState().show(saveFailureToast(classifySaveError(error)), 'error');
    } finally {
      if (exportedUri) discardExport(exportedUri);
      inFlight.current = false;
      // The toast is global and outlives this screen, so a save that finishes
      // after the user has navigated away still reports itself. Only the
      // local busy flag needs the mounted check.
      if (mounted.current) setSaving(false);
    }
  }, []);

  return { saving, save };
}
