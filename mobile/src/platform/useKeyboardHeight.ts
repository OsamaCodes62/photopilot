// mobile/src/platform/useKeyboardHeight.ts
//
// imaging/useStageLayout.ts's keyboard-height number, sourced from
// react-native-keyboard-controller's WILL-show/WILL-hide native events
// rather than its own useKeyboardState hook — which is wired to
// DID-show/DID-hide (see that library's useKeyboardState/index.ts: its
// EVENTS array is exactly ["keyboardDidShow", "keyboardDidHide"]), meaning
// it only updates once the keyboard's own native show/hide animation has
// ALREADY finished.
//
// That distinction is not academic: useStageLayout.ts's own header comment
// deliberately chose the simpler "did" hook on the theory that PhotoStage's
// own 320ms withTiming was "the actual smooth... motion," decoupled from
// per-frame keyboard sampling by design. In practice that meant TWO
// sequential animations, not one — the real keyboard slides up over its own
// ~250ms system animation, and only once THAT finishes does the "did" event
// fire, our own state update land, and PhotoStage's 320ms photo-shrink even
// begin. What that reads as, on screen, is exactly what a user described
// it as unprompted: "the keyboard comes up first, then the lower area."
//
// Firing off `keyboardWillShow`/`keyboardWillHide` instead starts our own
// animation at approximately the moment the keyboard's own motion begins,
// so the two run concurrently rather than end to end. Deliberately still
// NOT the library's own useReanimatedKeyboardAnimation/useKeyboardHandler
// worklet hooks (continuous, per-frame keyboard-progress tracking) — this
// keeps the same "one settled number, on a normal React state update" shape
// useStageLayout.ts already has everywhere else; it only moves WHEN that
// number updates, not what kind of value it is.
import { useEffect, useState } from 'react';
import { KeyboardEvents } from 'react-native-keyboard-controller';

export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const willShow = KeyboardEvents.addListener('keyboardWillShow', (e) => {
      setHeight(e.height);
    });
    const willHide = KeyboardEvents.addListener('keyboardWillHide', () => {
      setHeight(0);
    });
    return () => {
      willShow.remove();
      willHide.remove();
    };
  }, []);

  return height;
}
