// mobile/src/app/ImportSheetHost.tsx
//
// See state/importSheetStore.ts for why this is hoisted out of HomeScreen:
// rendered as a sibling of RootNavigator in App.tsx (after it, so it paints
// on top), it sits above the whole navigation tree — tab bar included —
// rather than being trapped inside Home's own tab-screen content the way a
// BottomSheet mounted directly in HomeScreen would be.
//
// Nothing is mounted until the sheet is first asked for, and the picker and
// project-creation code (expo-image-picker, the image manipulator, uuid)
// load when a photo is actually chosen: none of it is part of the first
// frame, and this host sits at the app root.
import React, { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { BottomSheet } from '../design/components/BottomSheet';
import { Scrim } from '../design/components/Scrim';
import { useProjectStore } from '../state/projectStore';
import { useImportSheetStore } from '../state/importSheetStore';
import { ImportSheet } from '../sheets/ImportSheet';
import { SHEET_TITLE } from '../sheets/types';
import { navigate } from './navigationRef';

const IMPORT_SHEET_HEIGHT = 220;

type PickSource = 'library' | 'camera';

export function ImportSheetHost() {
  const open = useImportSheetStore((s) => s.open);
  // `mounted` on first request; `shown` a frame later, so the sheet's first
  // appearance still slides in from off-screen rather than popping in.
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (!open) {
      setShown(false);
      return;
    }
    setMounted(true);
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const setOpen = useImportSheetStore((s) => s.setOpen);
  const createProject = useProjectStore((s) => s.createProject);

  const handleImport = useCallback(
    async (origin: PickSource) => {
      setOpen(false);
      try {
        /* eslint-disable @typescript-eslint/no-require-imports -- deliberately lazy; see the header */
        const { pickImageFromCamera, pickImageFromLibrary } =
          require('../platform/pickImage') as typeof import('../platform/pickImage');
        const { createProjectFromImport } =
          require('../domain/createProject') as typeof import('../domain/createProject');
        /* eslint-enable @typescript-eslint/no-require-imports */
        const picked = await (origin === 'camera' ? pickImageFromCamera : pickImageFromLibrary)();
        if (!picked) return;
        const project = await createProjectFromImport({ ...picked, origin });
        createProject(project);
        navigate('Editor', { projectId: project.id });
      } catch (e) {
        Alert.alert('Import Failed', String(e));
      }
    },
    [setOpen, createProject]
  );

  if (!mounted) return null;

  return (
    <>
      <Scrim
        visible={shown}
        accessibilityLabel={`Close ${SHEET_TITLE.import}`}
        onPress={() => setOpen(false)}
      />
      <BottomSheet
        open={shown}
        height={IMPORT_SHEET_HEIGHT}
        accessibilityLabel={SHEET_TITLE.import}
        onDismiss={() => setOpen(false)}
      >
        <ImportSheet
          onChoosePhotos={() => handleImport('library')}
          onTakePhoto={() => handleImport('camera')}
        />
      </BottomSheet>
    </>
  );
}
