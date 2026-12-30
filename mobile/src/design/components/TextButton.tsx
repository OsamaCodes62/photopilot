// mobile/src/design/components/TextButton.tsx
//
// Bakes in the 44pt rule as Tier A (plan/05-milestone-1.md Step 9): the
// design's own CSS trick for its 14 uses of this pattern — min-height:44px
// plus negative margins to reclaim the extra box — has no direct RN
// equivalent (no inline formatting context, and a negative margin silently
// drops touch on Android, see the Step 9 writeup). Tier A sidesteps both:
// the button owns a real 44pt box and centers its label in it, so callers
// reduce neighbouring padding instead of fighting layout. Tiers B/C (a
// parent-provided hitSlop box, and the iOS-only negative-margin escape
// hatch) aren't built here — no call site needs them yet.
import React from 'react';
import { AccessibilityState, Pressable, StyleSheet, ViewStyle } from 'react-native';
import { touch } from '../layout';
import { AppText, TextVariant } from './AppText';

interface TextButtonProps {
  label: string;
  onPress: () => void;
  variant?: TextVariant;
  color?: string;
  style?: ViewStyle;
  /** Screen-reader name. Defaults to the visible `label` — these buttons
   *  are the app's most repeated one-word controls ("Undo", "Done", three
   *  identical "Go back"s in one History list), so most call sites DO want
   *  to widen it. Keep the visible word inside the override (WCAG 2.5.3). */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Reported, not enforced: this button has no `disabled` prop, and
   *  several call sites are visually dimmed while still being harmless
   *  no-ops when pressed (AdjustSheet's Reset). Announcing that state is
   *  additive; making the press actually stop would be a behaviour change. */
  accessibilityState?: AccessibilityState;
}

export function TextButton({
  label,
  onPress,
  variant = 'sheetText',
  color,
  style,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
}: TextButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState}
      onPress={onPress}
      hitSlop={8}
      style={({ pressed }) => [styles.base, pressed && styles.pressed, style]}
    >
      <AppText variant={variant} color={color}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: touch.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.6,
  },
});
