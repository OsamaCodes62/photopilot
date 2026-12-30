import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project } from '../domain/types';
import { useToastStore } from '../state/toastStore';
import { discardExport, exportActiveVersion } from './exporter';
import { shareExportedFile } from './shareExportedFile';

export interface SharePhoto {
  sharing: boolean;
  share(project: Project | null): Promise<void>;
}

/** Bake exactly what is on screen, open the OS share sheet, then remove the
 * transient full-resolution export after the receiving app is finished with
 * it. Mirrors useSavePhoto so Save and Share cannot drift to different pixels. */
export function useSharePhoto(): SharePhoto {
  const [sharing, setSharing] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const share = useCallback(async (project: Project | null) => {
    if (!project || inFlight.current) return;
    inFlight.current = true;
    setSharing(true);

    let exportedUri: string | null = null;
    try {
      const exported = await exportActiveVersion(project);
      exportedUri = exported.uri;
      const available = await shareExportedFile(exported.uri);
      if (!available) {
        useToastStore.getState().show('Sharing is not available on this device.', 'error');
      }
    } catch {
      useToastStore.getState().show('Could not share this photo. Please try again.', 'error');
    } finally {
      if (exportedUri) discardExport(exportedUri);
      inFlight.current = false;
      if (mounted.current) setSharing(false);
    }
  }, []);

  return { sharing, share };
}
