import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Bottom tab bar. Active tint (ember #C25A2E) vs inactive (this default,
 *  ink-42) is the caller's job — pass `color` from the active tab index. */
export const TabHomeIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 10.5L12 4l8 6.5V20a1 1 0 01-1 1H5a1 1 0 01-1-1z"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(26,24,21,0.42)' }
);

/** The selected Home tab: the same house, filled. */
export const TabHomeFilledIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 10.5L12 4l8 6.5V20a1 1 0 01-1 1H5a1 1 0 01-1-1z"
      fill={color}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#C25A2E' }
);
