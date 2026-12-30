// mobile/src/design/components/Scrim.tsx
//
// Step 20. rgba(8,7,7,.5) + blur(2), fading over duration.fade (200ms), tap
// to dismiss. NOT rendered for the Adjust/More-tools sheets — see
// sheets/types.ts's sheetShowsScrim; the caller decides whether to mount
// this at all, it has no sheet-type awareness of its own.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { BlurView } from 'expo-blur';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { blur } from '../elevation';
import { duration } from '../motion';

interface ScrimProps {
  visible: boolean;
  onPress: () => void;
  /** What dismissing actually closes, for the screen-reader name —
   *  "Close Edit history". Defaults to a generic "Close". */
  accessibilityLabel?: string;
}

export function Scrim({ visible, onPress, accessibilityLabel }: ScrimProps) {
  // Mounted only while shown or fading out. Hidden scrims are mounted
  // everywhere a sheet can open (one sits over the whole app for the import
  // sheet), and on iOS each used to keep a full-screen blur view alive at
  // opacity 0 for the life of the screen.
  const [mounted, setMounted] = useState(visible);
  const opacity = useSharedValue(visible ? 1 : 0);
  // What the caller wants NOW. The fade-out's completion arrives a frame or
  // more later, and by then the scrim may have been asked back — a sheet
  // opened right after mounting, or reopened mid-fade. Unmounting on a stale
  // "hidden" is what left the import sheet with no dim and nothing to tap.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const unmountIfStillHidden = useCallback(() => {
    if (!visibleRef.current) setMounted(false);
  }, []);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      opacity.value = withTiming(1, { duration: duration.fade });
    } else {
      opacity.value = withTiming(0, { duration: duration.fade }, (finished) => {
        if (finished) runOnJS(unmountIfStillHidden)();
      });
    }
  }, [opacity, unmountIfStillHidden, visible]);

  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));

  if (!mounted) return null;

  return (
    <Animated.View style={[StyleSheet.absoluteFill, style]} pointerEvents={visible ? 'auto' : 'none'}>
      <Pressable
        testID="scrim"
        // A real, reachable dismiss control, not decoration — it is the
        // only way out of the sheets that have no Cancel row. Its blur and
        // tint fills below are the decoration.
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? 'Close'}
        accessibilityHint="Dismisses the panel and returns to the screen behind it"
        style={StyleSheet.absoluteFill}
        onPress={onPress}
      >
        {Platform.OS === 'ios' && (
          <BlurView
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            intensity={blur.scrim}
            tint="dark"
            style={StyleSheet.absoluteFill}
          />
        )}
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[StyleSheet.absoluteFill, styles.tint]}
        />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  tint: { backgroundColor: 'rgba(8,7,7,0.5)' },
});
