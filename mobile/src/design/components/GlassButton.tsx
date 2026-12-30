// mobile/src/design/components/GlassButton.tsx
//
// Generalises src/ui/components/GlassPanel.tsx (PhotoLab's dark-blue panel:
// one hardcoded tint, one intensity, radius.xl — left untouched, see
// design/index.ts's header) into the seven blur radii / two saturations /
// per-surface tint PhotoPilot actually needs. `backdrop-filter`'s
// `saturate()` has no expo-blur equivalent — the translucent `tint` fill
// layered over the blur is what stands in for it; see design/elevation.ts.
//
// Android needs `experimentalBlurMethod="dimezisBlurView"` and has known
// artifacts under the New Architecture; `solid` is the pre-tuned fallback
// fill for a device where that verification fails — the designer still
// needs to sign off on its alpha (plan/05-milestone-1.md Step 9).
import React from 'react';
import { AccessibilityState, Platform, Pressable, StyleSheet, View, ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import Animated from 'react-native-reanimated';
import { blur } from '../elevation';
import { radii } from '../layout';
import { press } from '../motion';
import { usePressScale } from './usePressScale';

export type BlurKey = keyof typeof blur;

interface GlassButtonProps {
  children: React.ReactNode;
  onPress?: () => void;
  blurKey: BlurKey;
  tint: string; // the translucent fill from colors.ts that pairs with `blurKey`
  solidFallback?: string; // this surface's pre-tuned Android fallback, if verification fails
  radius?: number;
  size?: number;
  /** Positioning WITHIN the parent — how much room this button takes in the
   *  row or where it sits absolutely. Applied to the outer wrapper. */
  style?: ViewStyle;
  /** The blurred surface's OWN box: its height, and how it arranges the
   *  children inside it. Separate from `style` because they land on
   *  different views, and putting layout in the wrong one silently does
   *  nothing: every icon-only caller passes `size` and gets a square, but a
   *  labelled button that passed `flexDirection: 'row'` + `height` + `gap`
   *  through `style` had all of it applied to a wrapper that lays out
   *  exactly one child, while the Pressable actually holding the icon and
   *  the label kept `styles.base`'s default column direction and its
   *  content-sized box — which is how Refine ended up as a small square with
   *  its icon stacked on its label and the label spilling out of the glass. */
  contentStyle?: ViewStyle;
  /** REQUIRED in practice for every pressable use: this is the app's
   *  icon-only surface (the 44px header circles — back, compare, kebab —
   *  and the 54px Adjust button), and a bare glyph child announces
   *  nothing at all without it. Not typed as required only because the
   *  component is also mounted as a plain non-pressable glass panel. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
}

export function GlassButton({
  children,
  onPress,
  blurKey,
  tint,
  solidFallback,
  radius = radii.button,
  size,
  style,
  contentStyle,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
}: GlassButtonProps) {
  const { style: pressStyle, onPressIn, onPressOut } = usePressScale(press.chip);
  const useSolidFallback = Platform.OS === 'android';

  return (
    <Animated.View style={[pressStyle, style]}>
      <Pressable
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={accessibilityState}
        onPress={onPress}
        onPressIn={onPress ? onPressIn : undefined}
        onPressOut={onPress ? onPressOut : undefined}
        style={[
          styles.base,
          { borderRadius: radius },
          size ? { width: size, height: size } : null,
          // Fills the wrapper when the wrapper is the one with a size (a
          // flex row slot, say). A no-op when it shrink-wraps, which is
          // every `size`-based caller.
          size ? null : styles.fillWrapper,
          useSolidFallback ? { backgroundColor: solidFallback ?? tint } : null,
          contentStyle,
        ]}
      >
        {!useSolidFallback && (
          <BlurView
            intensity={blur[blurKey]}
            // expo-blur's own default tint is 'default', which resolves to a
            // WHITE rgba(255,255,255, intensity/100*0.3) overlay
            // (getBackgroundColor.ts) — every current caller of GlassButton
            // is on a dark ("stage"/"tray") surface, so leaving this unset
            // washes the whole screen light on Android: dimezisBlurView's
            // known clipping artifacts (see this file's own header comment)
            // let that white tint bleed past the button's own 44/54px
            // bounds instead of staying contained by the Pressable's
            // overflow:hidden below.
            tint="dark"
            experimentalBlurMethod="dimezisBlurView"
            style={StyleSheet.absoluteFill}
          />
        )}
        {!useSolidFallback && <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />}
        {children}
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  base: {
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fillWrapper: {
    alignSelf: 'stretch',
    flexGrow: 1,
  },
});
