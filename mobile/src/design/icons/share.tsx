import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Result screen "Share" text button and the export sheet's "Share…" row —
 *  same shape both places, differing only in size/color at the call site. */
export const ShareIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 16V4M8 7.5L12 3.5l4 4M6 13v6a1 1 0 001 1h10a1 1 0 001-1v-6"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(247,244,239,0.6)' }
);
