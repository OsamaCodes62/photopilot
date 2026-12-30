import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Adjust sheet footer transform-tool row. Note: per ADR-003 §C4, Flip has
 *  no wired implementation yet — this is the icon only. */
export const FlipIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 3v18M8 7L4 12l4 5M16 7l4 5-4 5"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.8)' }
);
