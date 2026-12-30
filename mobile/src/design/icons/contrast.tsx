import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor tool row "Contrast" — a ring with its right half filled. */
export const ContrastIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Circle cx={12} cy={12} r={8} stroke={color} strokeWidth={strokeWidth} />
      <Path d="M12 4a8 8 0 0 1 0 16z" fill={color} />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
