// mobile/src/design/elevation.ts
import { Platform, ViewStyle } from 'react-native';

/** RN 0.81.5 ships the `boxShadow` style prop, which reproduces the CSS exactly
 *  including colour. VERIFY ON AN ANDROID DEVICE before relying on it: Android
 *  historically had only monochrome `elevation`. Each entry carries a legacy
 *  fallback so a failed verification is a one-line switch, not a redesign. */
export const shadow = {
  emberButton: '0px 10px 24px rgba(194,90,46,0.24)',
  emberCta: '0px 10px 26px rgba(194,90,46,0.28)',
  photoStage: '0px 26px 60px rgba(0,0,0,0.5)',
  processingStage: '0px 26px 70px rgba(0,0,0,0.55)',
  tabBar: '0px 6px 24px rgba(26,24,21,0.1)',
  toast: '0px 8px 24px rgba(0,0,0,0.35)',
  sliderKnob: '0px 2px 12px rgba(0,0,0,0.5)',
  cmpKnob: '0px 5px 16px rgba(0,0,0,0.35)',
  cmpDivider: '0px 0px 16px rgba(0,0,0,0.45)',
  androidFab: '0px 4px 10px rgba(194,90,46,0.35)',
} as const;

/** Legacy per-platform fallback, if boxShadow fails Android verification. */
export const shadowLegacy: Record<'photoStage' | 'emberButton', ViewStyle> = {
  photoStage: Platform.select({
    ios: {
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 26 },
      shadowOpacity: 0.5,
      shadowRadius: 30,
    },
    default: { elevation: 18 },
  })!,
  emberButton: Platform.select({
    ios: {
      shadowColor: '#C25A2E',
      shadowOffset: { width: 0, height: 10 },
      shadowOpacity: 0.24,
      shadowRadius: 12,
    },
    default: { elevation: 8 }, // monochrome; the ember lift is lost
  })!,
};

/** Focus / selection rings. CSS `box-shadow: 0 0 0 Npx c` is a border in RN —
 *  it must not change layout, so put it on a wrapper or use borderWidth with
 *  matching padding compensation. */
export const ring = {
  versionSelected: { borderWidth: 2, borderColor: '#C25A2E' },
  versionUnselected: { borderWidth: 1, borderColor: 'rgba(255,255,255,0.14)' },
  focusGlow: { borderWidth: 3, borderColor: 'rgba(194,90,46,0.13)' },
} as const;

/** expo-blur takes `intensity` 0-100, NOT a pixel radius, and has no `saturate`.
 *  Layer the matching translucent fill from colors.ts over the blur and accept
 *  the saturation loss. These are eyeball-calibrated starting points — tune on
 *  a device against the prototype, they are not a formula. */
export const blur = {
  scrim: 8, // CSS blur(2px)
  badge: 25, // blur(8px)
  chip: 30, // blur(10px)
  headerCircle: 45, // blur(16px), also toast
  tabBar: 70, // blur(24px) saturate(180%)
  tray: 80, // blur(28px) saturate(150%)
  sheet: 85, // blur(30px) saturate(170%)
} as const;

/** Android fallback when experimentalBlurMethod is unacceptable. See plan/03-design-system.md §7. */
export const solidFallback = {
  sheet: 'rgba(26,24,23,0.98)',
  tray: 'rgba(24,22,21,0.98)',
  tabBar: 'rgba(245,242,237,0.96)',
} as const;
