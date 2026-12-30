// mobile/src/design/icons/Icon.tsx
//
// The shared wrapper every glyph is built from: owns size/color/strokeWidth
// so each glyph file supplies only its shape. Spec: 1.6-1.9px stroke, round
// caps and joins, 15-22px (plan/05-milestone-1.md Step 8) — several glyphs
// intentionally default OUTSIDE that range (check, close, chevronBack,
// chevronDisclosure read bolder on purpose; sparkle is filled, not stroked,
// so its strokeWidth is unused) — each glyph's own file documents why.
//
// Non-square glyphs (chevronBack 14x22, kebab 22x6, chevronDisclosure 8x14,
// compareChevron 20x12) pass their own viewBox aspect so `size` scales the
// LONG edge rather than forcing a square box.
import React from 'react';
import Svg from 'react-native-svg';

export interface IconProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
}

interface SvgIconOptions {
  viewBoxWidth: number;
  viewBoxHeight: number;
  defaultStrokeWidth: number;
  defaultColor: string;
}

export function svgIcon(
  render: (p: { strokeWidth: number; color: string }) => React.ReactNode,
  opts: SvgIconOptions
) {
  const long = Math.max(opts.viewBoxWidth, opts.viewBoxHeight);
  return function IconGlyph({
    size = 20,
    color = opts.defaultColor,
    strokeWidth = opts.defaultStrokeWidth,
  }: IconProps) {
    const width = (size * opts.viewBoxWidth) / long;
    const height = (size * opts.viewBoxHeight) / long;
    return (
      <Svg
        // Every glyph in this set is decorative: each one either sits
        // inside a control that carries its own accessibilityLabel (the
        // 44px header circles, the transform row, the tab bar) or next to
        // a visible text label saying the same thing (Generate's sparkle,
        // Import's camera). None of them is ever the sole carrier of
        // meaning, so none of them should be a stop in the reading order.
        // A glyph that ever becomes meaningful on its own needs a label on
        // its PARENT control, not here — this factory takes no per-call
        // accessibility props precisely so that stays true.
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        width={width}
        height={height}
        viewBox={`0 0 ${opts.viewBoxWidth} ${opts.viewBoxHeight}`}
        fill="none"
      >
        {render({ strokeWidth, color })}
      </Svg>
    );
  };
}
