import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The small list-row `›` (profile settings rows, Adjust sheet's "More ›").
 *  Non-square viewBox (8x14) and a 2px stroke, both deliberately outside
 *  Step 8's general spec. Distinct from compareChevron.tsx (a double `‹ ›`
 *  at a different viewBox) and chevronBack.tsx (a taller single `‹`). */
export const ChevronDisclosureIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M1 1l6 6-6 6"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 8, viewBoxHeight: 14, defaultStrokeWidth: 2, defaultColor: 'rgba(26,24,21,0.3)' }
);
