import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Reused at two weights depending on how "loud" the confirmation needs to
 *  read: 2.2 (AREA SELECTED chip, #FFF7F2 — this default) or 2.4 (error
 *  pill / paywall benefits / toast, all #C25A2E) — override both props at
 *  the 2.4 call sites rather than adding a second component. Both are
 *  already above Step 8's general 1.6-1.9px range, deliberately. */
export const CheckIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 12.5l5 5L20 6.5"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 2.2, defaultColor: '#FFF7F2' }
);
