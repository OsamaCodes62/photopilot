// mobile/src/design/components/BottomSheet.tsx
//
// Step 20. Hand-built rather than @gorhom/bottom-sheet — that library would
// fight six explicit requirements: the exact curve/duration, tap-to-dismiss
// (owned by Scrim.tsx, a sibling, not this component), one-sheet-at-a-time,
// the Adjust <-> More tools in-place content swap, the no-scrim variants,
// and the prompt tray being removed from layout (not hidden) while a sheet
// is open. None of those last four are this component's concern either —
// they're call-site conventions, documented below, not something a single
// component can enforce on its own.
//
// translateY(101%) -> 0 (100% + a hair, so no seam is visible at the sheet's
// own top edge) over duration.sheet (340ms) emphasized.
//
// Call-site conventions this relies on:
// - Render Scrim, then this, then tabs, then Toast, in that order in ONE
//   parent View — z-order comes from render order (Android fights zIndex
//   against elevation), not a zIndex prop here.
// - Mount exactly one BottomSheet per screen; swap which sheet's content is
//   passed as `children` based on which SheetKind is active, rather than
//   mounting one BottomSheet per sheet type — that's what keeps "only one
//   sheet is ever mounted" true.
// - When `open` is for 'adjust' or 'advanced', also set the prompt tray's
//   own style to `display: 'none'` and the stage's `bottomInset` (Step 18)
//   to stagePadBottom(sheet) (Step 19) — this component only draws itself.
import React, { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, radii } from '../index';
import { curve, duration } from '../motion';

const DRAG_HANDLE = { width: 38, height: 4 };
const DISMISS_DRAG_THRESHOLD = 80; // px of downward drag that commits a dismiss

interface BottomSheetProps {
  open: boolean;
  /** The height of the sheet's CONTENT. The system's bottom inset is added
   *  on top of it here, so a caller states the space its content needs and
   *  never has to know what the device puts below it. */
  height: number;
  onDismiss: () => void;
  children?: React.ReactNode;
  /** Names the sheet for a screen reader — "Adjust", "Edit history",
   *  "Import a photo". The caller knows which SheetKind's content it just
   *  passed as `children`; this component deliberately has no sheet-type
   *  awareness of its own (see this file's header). */
  accessibilityLabel?: string;
  testID?: string;
}

export function BottomSheet({ open, height, onDismiss, children, accessibilityLabel, testID }: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  const handleDismiss = useCallback(() => onDismiss(), [onDismiss]);

  // This sheet is `bottom: 0` in a window that runs edge-to-edge on Android,
  // so without this its last row is drawn UNDERNEATH the system navigation
  // bar — on a 3-button device the Adjust sheet's Crop/Rotate/Flip row sat
  // directly on top of back/home/recents, both unreadable and a coin-flip
  // as to which one a tap hit.
  //
  // Grown rather than padded-in-place: `height` is what the caller's content
  // needs, and eating the inset out of it would silently shrink every
  // sheet's content by ~24-48px on Android. The stage's own math already
  // reserves `bottomInset + safeAreaBottom` for an open sheet
  // (imaging/stageLayout.ts), so the photo above stays correctly clear of
  // exactly this total.
  const total = height + insets.bottom;

  const style = useAnimatedStyle(() => ({
    transform: [
      { translateY: withTiming(open ? 0 : total * 1.01, { duration: duration.sheet, easing: curve.emphasized }) },
    ],
  }));

  const dragHandle = Gesture.Pan().onEnd((e) => {
    if (e.translationY > DISMISS_DRAG_THRESHOLD) {
      runOnJS(handleDismiss)();
    }
  });

  return (
    <Animated.View
      testID={testID}
      // The sheet animates off-screen rather than unmounting (see this
      // file's header), so its contents stay in the view hierarchy — and,
      // without these three props, in the accessibility tree: a closed
      // sheet's buttons would still be swipe-focusable while being
      // untouchable (`pointerEvents: none`), which is worse than an
      // unlabelled control. Open, `accessibilityViewIsModal` traps iOS
      // VoiceOver inside the sheet; `importantForAccessibility` is the
      // Android half of both jobs.
      accessibilityViewIsModal={open}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
      accessibilityLabel={accessibilityLabel}
      style={[styles.sheet, { height: total, paddingBottom: insets.bottom }, style]}
      pointerEvents={open ? 'box-none' : 'none'}
    >
      <GestureDetector gesture={dragHandle}>
        {/* The grab handle is a drag affordance with no discrete action a
            screen reader could perform — dismissal is reachable from the
            scrim and each sheet's own Done/Cancel control. */}
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.handleArea}
        >
          <View style={styles.handle} />
        </View>
      </GestureDetector>
      <View style={styles.content}>{children}</View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radii.sheetTop, // 24
    borderTopRightRadius: radii.sheetTop,
    backgroundColor: colors.sheet,
    overflow: 'hidden',
  },
  handleArea: {
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  handle: {
    width: DRAG_HANDLE.width,
    height: DRAG_HANDLE.height,
    borderRadius: DRAG_HANDLE.height / 2,
    backgroundColor: colors.hairlineDark,
  },
  content: {
    flex: 1,
  },
});
