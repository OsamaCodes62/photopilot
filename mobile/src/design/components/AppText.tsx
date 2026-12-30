// mobile/src/design/components/AppText.tsx
//
// ADR-003 row 17: the Dynamic Type cap (maxFontSizeMultiplier 1.2) is
// applied by the type ramp, not per caller. RN has no way to bake
// maxFontSizeMultiplier into a TextStyle object (it's a Text prop, not a
// style), so this wrapper is the type ramp's other half — every render goes
// through it instead of raw `Text` + `type.xxx` + a hand-typed multiplier at
// each call site.
import React from 'react';
import { Text, TextProps } from 'react-native';
import { type } from '../type';

const MAX_FONT_SCALE = 1.2;

export type TextVariant = keyof typeof type;

interface AppTextProps extends Omit<TextProps, 'style'> {
  variant: TextVariant;
  color?: string;
  style?: TextProps['style'];
}

export function AppText({ variant, color, style, ...rest }: AppTextProps) {
  return (
    <Text
      {...rest}
      maxFontSizeMultiplier={MAX_FONT_SCALE}
      style={[type[variant], color ? { color } : null, style]}
    />
  );
}
