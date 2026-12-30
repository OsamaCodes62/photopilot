import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Paywall close button. 2px stroke, deliberately above Step 8's general
 *  1.6-1.9px range; the two strokes don't meet so no linejoin is needed. */
export const CloseIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path d="M6 6l12 12M18 6L6 18" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 2, defaultColor: 'rgba(247,244,239,0.85)' }
);
