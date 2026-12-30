import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor tool row "Warmth" — a thermometer. */
export const WarmthIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path
        d="M10 13.5V5.5a2 2 0 0 1 4 0v8a4 4 0 1 1-4 0z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={16.8} r={1.4} fill={color} />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
