// mobile/src/design/components/PrimaryButton.tsx
//
// Ember fill, radius 16, the ember drop shadow. Height is per-surface
// (touch.primaryButton — editor/result/refine/error use 54; paywall 56,
// home/export 58, empty 52), defaulting to 'editor'. Press scale uses
// motion.ts's press.primary (0.982, "Generate, Save, Refine") rather than
// plan/05-milestone-1.md Step 9's blanket ".978" prose — that value is
// press.homeCta, a different screen's button, not this one.
//
// Disabled swaps fill/label rather than dimming opacity, and drops the
// shadow. Step 9: "Tapping while disabled focuses the prompt field, it does
// not error" — that's the prompt screen's concern (it owns the field ref),
// not this component's; disabled here simply ignores onPress.
import React from 'react';
import { Pressable, StyleSheet, ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, gradients, press, radii, touch } from '../index';
import { shadow } from '../elevation';
import { AppText } from './AppText';
import { usePressScale } from './usePressScale';

export type PrimaryButtonSurface = keyof typeof touch.primaryButton;

interface PrimaryButtonProps {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  surface?: PrimaryButtonSurface;
  /** The design prefixes a handful of these with the ember sparkle —
   *  Generate, Refine — but most have none. Caller supplies the glyph
   *  (already coloured); this just lays it out before the label. */
  icon?: React.ReactNode;
  style?: ViewStyle;
  /** Screen-reader name. Defaults to the visible `label`; override only
   *  where the visible word alone is ambiguous out of context ("Save" ->
   *  "Save photo to your library"). Must still CONTAIN the visible label
   *  (WCAG 2.5.3 Label in Name) so voice-control users can say what they
   *  see. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** Fill with `gradients.ember` instead of flat ember. Opt-in, and only the
   *  paywall opts in — every other primary action in the app is solid, which
   *  is what keeps the gradient meaning "this is the purchase". Ignored when
   *  disabled, which has its own flat treatment. */
  gradient?: boolean;
}

export function PrimaryButton({
  label,
  onPress,
  disabled = false,
  surface = 'editor',
  icon,
  style,
  accessibilityLabel,
  accessibilityHint,
  gradient = false,
}: PrimaryButtonProps) {
  const { style: pressStyle, onPressIn, onPressOut } = usePressScale(press.primary);
  const height = touch.primaryButton[surface];

  return (
    <Animated.View style={[pressStyle, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={disabled ? undefined : onPress}
        onPressIn={disabled ? undefined : onPressIn}
        onPressOut={disabled ? undefined : onPressOut}
        style={[
          styles.base,
          { height, borderRadius: radii.button },
          disabled ? styles.disabled : gradient ? styles.enabledGradient : styles.enabled,
        ]}
      >
        {!disabled && gradient && (
          <LinearGradient
            colors={gradients.ember}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={[StyleSheet.absoluteFill, { borderRadius: radii.button }]}
            pointerEvents="none"
          />
        )}
        {icon}
        <AppText variant="cta" color={disabled ? colors.boneDisabled : colors.emberInk}>
          {label}
        </AppText>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 24,
  },
  enabled: {
    backgroundColor: colors.ember,
    boxShadow: shadow.emberButton,
  } as ViewStyle,
  /** The gradient is an absolutely-positioned child, so the container keeps
   *  the shadow and clips the fill to the same radius. */
  enabledGradient: {
    overflow: 'hidden',
    boxShadow: shadow.emberButton,
  } as ViewStyle,
  disabled: {
    backgroundColor: colors.fillDark08,
  },
});
