import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Bottom tab bar. See tabHome.tsx for the active/inactive tint contract.
 *  One path, two subpaths: a closed circle (head) and an open arc
 *  (shoulders). */
export const TabProfileIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 11.5a4 4 0 100-8 4 4 0 000 8zM4.5 20.5a7.5 7.5 0 0115 0"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(26,24,21,0.42)' }
);

/** The selected Profile tab for a guest: the same person, filled — the
 *  shoulders closed along their base so they fill as a shape. */
export const TabProfileFilledIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M12 11.5a4 4 0 100-8 4 4 0 000 8zM4.5 20.5a7.5 7.5 0 0115 0z"
      fill={color}
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#C25A2E' }
);
