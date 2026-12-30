// Filled lightning bolt, no stroke — same "filled, not stroked" treatment as
// sparkle.tsx. Sits right after the big bonus-credit number in
// design/components/SignInBonusModal.tsx. Defaults to bone, this file set's
// usual colour for a glyph on a dark ground, same as everything else here.
import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

export const BoltIcon = svgIcon(
  ({ color }) => <Path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" fill={color} />,
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 0, defaultColor: '#F7F4EF' }
);
