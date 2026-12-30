// mobile/src/design/components/usePressScale.ts
//
// Every pressable primitive in this system animates the same way: scale to
// a per-component target on press-in, back to 1 on press-out, over
// duration.press with the `ease` curve. Only the target scale differs
// (press.homeCta / press.primary / press.chip) — see design/motion.ts.
import { useCallback } from 'react';
import { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { curve, duration } from '../motion';

export function usePressScale(scaleTo: number) {
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));

  const onPressIn = useCallback(() => {
    scale.value = withTiming(scaleTo, { duration: duration.press, easing: curve.ease });
  }, [scale, scaleTo]);

  const onPressOut = useCallback(() => {
    scale.value = withTiming(1, { duration: duration.press, easing: curve.ease });
  }, [scale]);

  return { style, onPressIn, onPressOut };
}
