// mobile/src/design/components/BrandLogo.tsx
//
// The PhotoPilot logo, in the two shapes the app draws it: the lockup (the
// P mark and the "PhotoPilot" wordmark) where the brand is named — Home's
// header — and the mark alone where the words would repeat a title — the
// sign-in chooser. Both are bundled PNGs cut from the brand artwork at 3x
// their display size (assets/brand/), so neither costs a decode bigger than
// what is on screen. The source artwork (logo-mark.png, logo-lockup.png,
// banner.webp) sits beside them for store listings and is never required
// here, so it never enters the bundle.
import React from 'react';
import { Image } from 'react-native';
import type { ImageStyle, StyleProp } from 'react-native';

const LOCKUP = require('../../../assets/brand/logo-lockup-header.png');
const MARK = require('../../../assets/brand/logo-mark-small.png');

/** Width over height of each file, so a caller states only a height. */
const ASPECT = { lockup: 239 / 66, mark: 129 / 168 } as const;

export function BrandLogo({
  variant,
  height,
  style,
}: {
  variant: 'lockup' | 'mark';
  height: number;
  style?: StyleProp<ImageStyle>;
}) {
  return (
    <Image
      source={variant === 'lockup' ? LOCKUP : MARK}
      style={[{ height, width: height * ASPECT[variant] }, style]}
      resizeMode="contain"
      accessibilityRole="image"
      accessibilityLabel="PhotoPilot"
      fadeDuration={0}
    />
  );
}
