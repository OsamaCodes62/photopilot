// mobile/src/design/profile/SheetModal.tsx
//
// The frame the Profile redesign's sheets share (Design/design_handoff_profile
// 4c, 4f, 4g): a warm dim over whatever is behind, and a cream sheet that
// rises from the bottom. Each sheet is its own `transparentModal` route
// (app/RootNavigator.tsx) rather than a view inside the screen under it, so
// it covers the tab bar as drawn and a back gesture / Android back closes it
// like any other screen.
//
// Two shapes:
//   * `action` — a content card then a separate Cancel card (4c, 4f), both
//     inset 8 on a tray panel that runs to the screen's bottom edge, so
//     the space kept clear of the system controls isn't bare dim. Tapping
//     the dim cancels.
//   * `large` — full width from `top: 120`, 32pt top corners (4g). Tapping
//     the dim does NOT close it: it holds a destructive form mid-entry.
//
// Both slide back down before the route pops, so leaving looks like the
// arrival played backwards rather than a cut. Dragging the sheet down past
// 80pt does the same.
import React, { useCallback, useEffect, useRef } from 'react';
import { BackHandler, Pressable, StyleSheet, View } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { curve, duration } from '../motion';
import { AppText } from '../components/AppText';
import { P, PT } from './tokens';

const DISMISS_DRAG = 80;
const OFFSCREEN = 900;
/** Space between an action sheet's Cancel card and the system inset (home
 *  indicator, Android gesture bar or nav buttons), so a thumb reaching for
 *  Cancel doesn't land on the system controls under it. */
const ACTION_BOTTOM_GAP = 16;

export interface SheetControls {
  /** Slides the sheet away, then pops the route; `then` runs after the pop. */
  close(then?: () => void): void;
}

interface SheetModalProps {
  kind: 'action' | 'large';
  accessibilityLabel: string;
  /** `action` only: the separate Cancel card's label. */
  cancelLabel?: string;
  /** While true, the dim, Cancel, back and drag do nothing — a request is
   *  in flight and leaving would orphan it. */
  locked?: boolean;
  children: (controls: SheetControls) => React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  /** Ride up with the keyboard — a sheet holding a text field. */
  avoidKeyboard?: boolean;
}

export function SheetModal({
  kind,
  accessibilityLabel,
  cancelLabel = 'Cancel',
  locked = false,
  children,
  contentStyle,
  avoidKeyboard = false,
}: SheetModalProps) {
  const keyboard = useReanimatedKeyboardAnimation();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  const closing = useRef(false);
  /** The `then` of `close`, kept on the JS side: handed to `runOnJS` it
   *  crosses to the UI thread and back as an argument, and in a release
   *  build comes out as a plain object — "Object is not a function", which
   *  crashed the app on sign-out. Only a flag-free `pop` goes through. */
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  useEffect(() => {
    progress.value = withTiming(1, { duration: duration.sheet, easing: curve.emphasized });
  }, [progress]);

  const pop = useCallback(() => {
    const then = afterClose.current;
    afterClose.current = undefined;
    if (navigation.canGoBack()) navigation.goBack();
    then?.();
  }, [navigation]);

  const close = useCallback(
    (then?: () => void) => {
      if (closing.current) return;
      closing.current = true;
      afterClose.current = then;
      progress.value = withTiming(0, { duration: 240, easing: curve.ease }, (finished) => {
        if (finished) runOnJS(pop)();
      });
    },
    [pop, progress]
  );

  const cancel = useCallback(() => {
    if (!lockedRef.current) close();
  }, [close]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      cancel();
      return true;
    });
    return () => sub.remove();
  }, [cancel]);

  const pan = Gesture.Pan()
    .activeOffsetY(8)
    .onUpdate((e) => {
      drag.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (drag.value > DISMISS_DRAG || e.velocityY > 900) {
        runOnJS(cancel)();
      }
      drag.value = withTiming(0, { duration: 200 });
    });

  const actionBottom = insets.bottom + ACTION_BOTTOM_GAP;
  const bottomInset = actionBottom - 8;
  const scrimStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateY:
          interpolate(progress.value, [0, 1], [OFFSCREEN, 0]) +
          drag.value +
          // `height` is negative while the keyboard is up; the sheet stops
          // 8pt above it, not above the home-indicator inset it covers.
          (avoidKeyboard ? Math.min(0, keyboard.height.value + keyboard.progress.value * bottomInset) : 0),
      },
    ],
  }));

  const controls: SheetControls = { close };

  return (
    <View style={StyleSheet.absoluteFill}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, scrimStyle]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Close ${accessibilityLabel}`}
          style={StyleSheet.absoluteFill}
          onPress={kind === 'action' ? cancel : undefined}
        />
      </Animated.View>

      <GestureDetector gesture={pan}>
        {kind === 'action' ? (
          <Animated.View
            accessibilityViewIsModal
            accessibilityLabel={accessibilityLabel}
            style={[styles.actionWrap, { paddingBottom: actionBottom }, sheetStyle]}
          >
            <View style={[styles.actionCard, contentStyle]}>{children(controls)}</View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={cancelLabel}
              disabled={locked}
              onPress={cancel}
              style={({ pressed }) => [styles.cancel, pressed && styles.pressed]}
            >
              <AppText variant="cta" style={PT.cancel} color={P.ink}>
                {cancelLabel}
              </AppText>
            </Pressable>
          </Animated.View>
        ) : (
          <Animated.View
            accessibilityViewIsModal
            accessibilityLabel={accessibilityLabel}
            style={[styles.large, { paddingBottom: insets.bottom }, sheetStyle, contentStyle]}
          >
            {children(controls)}
          </Animated.View>
        )}
      </GestureDetector>
    </View>
  );
}

export function Grabber() {
  return (
    <View style={styles.grabberRow}>
      <View style={styles.grabber} />
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { backgroundColor: P.scrim },
  actionWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: 8,
    paddingTop: 8,
    paddingHorizontal: 8,
    // Concentric with the cards' 32 inside the 8 inset.
    borderTopLeftRadius: 40,
    borderTopRightRadius: 40,
    backgroundColor: P.sheetTray,
  },
  actionCard: { borderRadius: 32, backgroundColor: P.sheet, overflow: 'hidden' },
  cancel: {
    height: 56,
    borderRadius: 22,
    backgroundColor: P.sheet,
    alignItems: 'center',
    justifyContent: 'center',
  },
  large: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 120,
    bottom: 0,
    borderTopLeftRadius: 32,
    borderTopRightRadius: 32,
    backgroundColor: P.sheet,
  },
  grabberRow: { alignItems: 'center', paddingTop: 10, paddingBottom: 6 },
  grabber: { width: 36, height: 5, borderRadius: 3, backgroundColor: P.ink15 },
  pressed: { opacity: 0.6 },
});
