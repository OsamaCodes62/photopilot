import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The closed padlock on the Earn credits free-tier bonus row. The design
 *  handoff (Design/design_handoff_home_rn) notes this glyph has no
 *  equivalent in the existing set and asks for one drawn to the same
 *  contract as the rest: 24x24 viewBox, 1.7 stroke, round caps and joins.
 *  Default colour is the paywall's light accent because the only call site
 *  today is that ember-tinted row; pass `color` anywhere else. */
export const PadlockIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M7 10.5V8a5 5 0 0110 0v2.5M5.5 10.5h13v9h-13z"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#E5873F' }
);
