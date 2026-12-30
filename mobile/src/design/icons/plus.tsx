import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Home "New photo" button (19px, #FFF7F2, width 1.9 — this default).
 *  Projects header "+" reuses this shape at width 1.8 / #1A1815 — override
 *  both props at that call site rather than adding a second component. */
export const PlusIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path d="M12 5v14M5 12h14" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.9, defaultColor: '#FFF7F2' }
);
