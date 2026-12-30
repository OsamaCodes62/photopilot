import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The Result screen's before/after slider knob. The one glyph
 *  plan/05-milestone-1.md Step 8 specifies exactly, down to the color:
 *  `M7 2L3 6l4 4M13 2l4 4-4 4`, viewBox 0 0 20 12, stroke #1A1815 width 1.9,
 *  round caps. Non-square viewBox — a double `‹ ›`, distinct from
 *  chevronDisclosure.tsx's single `›`. */
export const CompareChevronIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M7 2L3 6l4 4M13 2l4 4-4 4"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 20, viewBoxHeight: 12, defaultStrokeWidth: 1.9, defaultColor: '#1A1815' }
);
