import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor mask-entry chip icon (pen tip + baseline, two separate paths).
 *  Its color is the design's `accentIcon` switch — bone-85 as "Select
 *  area", ember once a mask exists and the chip reads "Area selected"; this
 *  default is the unselected state. */
export const SelectAreaIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path
        d="M15.5 4.5l4 4-9 9-4 1 1-4z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path d="M4 20.5h6" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.8, defaultColor: 'rgba(247,244,239,0.85)' }
);
