import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Import sheet's "Take a Photo" row. */
export const CameraIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path
        d="M3 8.5A2.5 2.5 0 015.5 6h1.2l1.2-2h8.2l1.2 2h1.2A2.5 2.5 0 0121 8.5v9A2.5 2.5 0 0118.5 20h-13A2.5 2.5 0 013 17.5z"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={13} r={3.4} stroke={color} strokeWidth={strokeWidth} />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: '#F7F4EF' }
);
