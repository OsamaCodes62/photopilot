// mobile/src/design/components/Toast.tsx
//
// Step 32. Global, non-interactive toast pill mounted once near the app root
// (App.tsx, as a sibling of ImportSheetHost) — reads state/toastStore.ts
// itself, no props. Glass pill at bottom:106, rgba(20,18,17,.9) + blur(16),
// 1px rgba(255,255,255,.12) border, the toast drop shadow, ember check 14px
// + 14.5px bone label. Rises 14px over 300ms emphasized, auto-dismisses at
// 2200ms, no dismiss control. The glyph follows the store's `tone`: the ember
// check for a success, the error mark in `danger` for a failure — a toast that
// reports "Allow photo access in Settings to save" under a tick is telling the
// user two opposite things at once.
//
// Two layers for the glass fill, not one, same reason as imaging/PhotoStage.tsx's
// box/clip split: `styles.pill` carries the radius, border and boxShadow with
// NO overflow clipping (clipping a view also clips its own shadow); `styles.clip`
// — a plain absoluteFill child, same radius, `overflow: hidden` — does the
// actual corner clipping of the blur/tint fill. Android skips BlurView entirely
// (dimezisBlurView artifacts, see GlassButton.tsx's header comment) — toastBg's
// own .9 alpha is opaque enough alone there.
//
// Animation follows the Scrim.tsx / BottomSheet.tsx idiom: a plain boolean
// (`visible`, derived from the store's `message`) drives `withTiming` calls
// written directly inside `useAnimatedStyle`, rather than a manually-driven
// shared value — Reanimated only re-runs the mapper when `visible` itself
// changes, so swapping the displayed text while already visible (a second
// toast fired before the first finished) does not replay the rise-in.
// `displayedMessage` is separate local state so the pill can keep rendering
// old text while it fades out after the store clears `message`.
import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, View, ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { colors, white } from '../colors';
import { blur, shadow } from '../elevation';
import { radii } from '../layout';
import { curve, duration } from '../motion';
import { useToastStore } from '../../state/toastStore';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';
import { CheckIcon } from '../icons/check';
import { ErrorMarkIcon } from '../icons/errorMark';
import { AppText } from './AppText';

export function Toast() {
  const message = useToastStore((s) => s.message);
  const tone = useToastStore((s) => s.tone);
  const clear = useToastStore((s) => s.clear);
  const reduceMotion = useReduceMotionEnabled();

  const [displayedMessage, setDisplayedMessage] = useState<string | null>(null);
  const visible = message !== null;

  useEffect(() => {
    if (message !== null) {
      setDisplayedMessage(message);
      const dismissTimer = setTimeout(() => clear(), duration.toastDwell);
      return () => clearTimeout(dismissTimer);
    }
    // message went back to null: keep the old text rendered through the
    // fade-out, then drop it once that animation has had time to finish.
    const hideTimer = setTimeout(() => setDisplayedMessage(null), duration.toastRise);
    return () => clearTimeout(hideTimer);
  }, [message, clear]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: withTiming(visible ? 1 : 0, { duration: duration.toastRise, easing: curve.emphasized }),
    // Reduce Motion: still fades in/out, just skips the 14px rise — per
    // Step 34's acceptance clause ("no toast rise"), not "no toast".
    transform: [
      {
        translateY: reduceMotion
          ? 0
          : withTiming(visible ? 0 : 14, { duration: duration.toastRise, easing: curve.emphasized }),
      },
    ],
  }));

  if (displayedMessage === null) return null;

  const skipBlur = Platform.OS === 'android';

  return (
    <View style={styles.wrapper} pointerEvents="none">
      <Animated.View
        // There is no dismiss control (2200ms auto-dismiss, see this file's
        // header), so this has to ANNOUNCE itself — a toast a screen-reader
        // user has to find by swiping has already disappeared. `alert` +
        // polite live region is the pair that makes iOS and Android each
        // speak it where it appears.
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={displayedMessage}
        style={[styles.pill, animatedStyle]}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.clip}
        >
          {!skipBlur && (
            <BlurView intensity={blur.headerCircle} tint="dark" style={StyleSheet.absoluteFill} />
          )}
          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.toastBg }]} />
        </View>
        <View style={styles.content}>
          {tone === 'error' ? (
            <ErrorMarkIcon size={14} color={colors.danger} strokeWidth={2.4} />
          ) : (
            <CheckIcon size={14} color={colors.ember} strokeWidth={2.4} />
          )}
          <AppText variant="label" color={colors.bone}>
            {displayedMessage}
          </AppText>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 106,
    alignItems: 'center',
  },
  pill: {
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: white(0.12),
    boxShadow: shadow.toast,
  } as ViewStyle,
  clip: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radii.pill,
    overflow: 'hidden',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
});
