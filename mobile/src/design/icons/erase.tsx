import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Mask toolbar "Erase" toggle button. */
export const EraseIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M8 20.5h11M4.5 17l7-10 7 5-5.5 8h-6z"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#F7F4EF' }
);
