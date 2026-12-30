import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor tool row "Color" — a droplet. */
export const SaturationIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 3.5c3.2 3.9 5.5 7 5.5 9.9a5.5 5.5 0 0 1-11 0c0-2.9 2.3-6 5.5-9.9z"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
