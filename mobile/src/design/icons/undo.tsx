import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Result screen "Undo" text button. */
export const UndoIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 9h10a5 5 0 010 10H9M8 5L4 9l4 4"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(247,244,239,0.6)' }
);
