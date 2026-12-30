import React from 'react';
import { Path, Rect } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Import sheet's "Choose from Photos" row. */
export const PhotoLibraryIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Rect x={3} y={5} width={18} height={14} rx={2.5} stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M3 15.5l4.5-4.5 4 4 3-3L21 17"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: '#F7F4EF' }
);
