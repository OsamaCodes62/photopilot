// mobile/src/design/components/QuickActionChip.tsx
//
// 44px tall, radius 999, 1px hairline-dark, ember sparkle + label, press
// scale(.96) — press.chip. Two visual states because the design's own chip
// literally changes both label and appearance once a mask exists: "Select
// area" (neutral) becomes "Area selected" (ember border + ember-tinted
// fill), per plan/05-milestone-1.md Step 9.
import React from 'react';
import { Pressable, StyleSheet, ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { colors, press, radii, touch } from '../index';
import { SparkleIcon } from '../icons/sparkle';
import { AppText } from './AppText';
import { usePressScale } from './usePressScale';

interface QuickActionChipProps {
  label: string;
  onPress: () => void;
  selected?: boolean;
  style?: ViewStyle;
  /** Defaults to the visible `label`. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
}

export function QuickActionChip({
  label,
  onPress,
  selected = false,
  style,
  accessibilityLabel,
  accessibilityHint,
}: QuickActionChipProps) {
  const { style: pressStyle, onPressIn, onPressOut } = usePressScale(press.chip);

  return (
    <Animated.View style={[pressStyle, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        // The chip's two visual states ARE its state (see this file's own
        // header): "Select area" -> "Area selected" changes both the label
        // and the fill, so `selected` has to be announced, not just drawn.
        accessibilityState={{ selected }}
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={[styles.base, selected ? styles.selected : styles.unselected]}
      >
        {/* Pure ornament — the ember AI marker repeats on every chip and
            says nothing the label doesn't. */}
        <SparkleIcon size={10} color={colors.ember} />
        <AppText variant="chip" color={selected ? colors.ember : colors.bone} style={styles.label}>
          {label}
        </AppText>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    height: touch.chip,
    borderRadius: radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  unselected: {
    backgroundColor: colors.fillDark,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  selected: {
    backgroundColor: colors.emberEntry,
    borderWidth: 1,
    borderColor: colors.ember,
  },
  label: {
    marginLeft: 2,
  },
});
