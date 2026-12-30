// mobile/src/features/editor-tour/tourStorage.ts
//
// Whether the editor's first-run tour (EditorTour.tsx) has been shown on this
// device. Under `@photopilot/`, so the account wipe resets it with everything
// else. Storage failures read as "not seen": at worst the two tips show again.
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = '@photopilot/editor-tour-v1';

export async function hasSeenEditorTour(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(KEY)) === '1';
  } catch {
    return false;
  }
}

export async function markEditorTourSeen(): Promise<void> {
  try {
    await AsyncStorage.setItem(KEY, '1');
  } catch {
    // Not fatal: the tour just shows again next time.
  }
}
