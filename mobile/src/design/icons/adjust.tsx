import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor footer "openAdjust" button — two slider tracks with hollow ring
 *  knobs (the circles inherit fill="none" from the parent Svg, same as the
 *  design's original markup, so they render as rings, not filled dots). */
export const AdjustIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path d="M4 8h9M18.5 8h1.5M4 16h4.5M13.5 16h6.5" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
      <Circle cx={15.5} cy={8} r={2.4} stroke={color} strokeWidth={strokeWidth} />
      <Circle cx={11} cy={16} r={2.4} stroke={color} strokeWidth={strokeWidth} />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
