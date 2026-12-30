// mobile/src/imaging/useStageLayout.ts
//
// Step 19's hook wrapper around stageLayout.ts's pure math — react to window
// size, safe-area insets, keyboard height and sheet/focus state, the same
// shape as PhotoLab's src/ui/layout/useEditorLayout.ts kept, its six numbers
// replaced.
//
// Keyboard height comes from platform/useKeyboardHeight.ts, NOT
// react-native-keyboard-controller's own useKeyboardState — that hook only
// updates on keyboardDidShow/DidHide (after the keyboard's own native
// animation has already finished), which made PhotoStage's photo-shrink
// play as a second, sequential animation instead of running alongside the
// real one. See that file's own header for the full reasoning; useResizeMode
// below is still this library's own (it sets the correct windowSoftInputMode
// for the lifetime of this hook, unrelated to which keyboard-height source
// is used).
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useResizeMode } from 'react-native-keyboard-controller';
import { useKeyboardHeight } from '../platform/useKeyboardHeight';
import { computeStageAvailableSpace, StageAvailableSpace, StageSheet } from './stageLayout';

export function useStageLayout(sheet: StageSheet, promptFocused: boolean, trayHeight?: number): StageAvailableSpace {
  useResizeMode();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardHeight();

  return computeStageAvailableSpace({
    windowWidth: width,
    windowHeight: height,
    safeAreaTop: insets.top,
    safeAreaBottom: insets.bottom,
    keyboardHeight,
    sheet,
    promptFocused,
    trayHeight,
  });
}
