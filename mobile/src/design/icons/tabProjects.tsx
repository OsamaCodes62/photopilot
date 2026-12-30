import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Bottom tab bar. See tabHome.tsx for the active/inactive tint contract. */
export const TabProjectsIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 6h6l1.5 2H20v11H4z"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(26,24,21,0.42)' }
);

/** The selected Projects tab: the same folder, filled. */
export const TabProjectsFilledIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 6h6l1.5 2H20v11H4z"
      fill={color}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#C25A2E' }
);
