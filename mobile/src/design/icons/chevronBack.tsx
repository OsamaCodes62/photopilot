import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor/Result top-bar back button. Non-square viewBox (14x22 — a tall
 *  aspect, not the canonical 24x24) and a 2.1px stroke — both deliberately
 *  outside Step 8's general 1.6-1.9px/square spec. */
export const ChevronBackIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M11 2L3 11l8 9"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 14, viewBoxHeight: 22, defaultStrokeWidth: 2.1, defaultColor: 'rgba(247,244,239,0.85)' }
);
