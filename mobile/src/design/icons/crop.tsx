import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Adjust sheet footer transform-tool row. Note: per ADR-003 §C4, Crop has
 *  no wired implementation yet — this is the icon only. */
export const CropIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M7 3v14h14M3 7h14v14"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.8)' }
);
