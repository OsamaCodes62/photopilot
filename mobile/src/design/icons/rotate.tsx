import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Adjust sheet footer transform-tool row — the one of the three transforms
 *  that is actually wired (design §9: "Rotate really rotates the stage
 *  90°"). */
export const RotateIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M20 12a8 8 0 10-3.2 6.4M20 6v5h-5"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.8)' }
);
