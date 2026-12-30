import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Result screen "Save" primary button and the export sheet's "Save to
 *  Photos" row — same shape both places, differing only in size/color at
 *  the call site. */
export const SaveIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19h14"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.8, defaultColor: '#FFF7F2' }
);
