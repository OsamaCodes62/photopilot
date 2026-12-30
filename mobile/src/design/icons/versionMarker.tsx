import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The small cross badge on the editor stage's "has edits" version pill.
 *  Deliberately its own shape, not a reuse of plus.tsx — the bars are
 *  centred differently (y=11.5 horizontal, 5.5-17.5 vertical vs. plus's
 *  y=12, 5-19), reading as an intentionally distinct "edited" marker. */
export const VersionMarkerIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path d="M6 11.5h12M12 5.5v12" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.9, defaultColor: 'rgba(247,244,239,0.8)' }
);
