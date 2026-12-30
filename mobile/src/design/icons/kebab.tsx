import React from 'react';
import { Circle } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor/Result "openMenu" overflow button — three filled dots, no path,
 *  no stroke at all. Non-square viewBox (22x6). */
export const KebabIcon = svgIcon(
  ({ color }) => (
    <>
      <Circle cx={3} cy={3} r={2.3} fill={color} />
      <Circle cx={11} cy={3} r={2.3} fill={color} />
      <Circle cx={19} cy={3} r={2.3} fill={color} />
    </>
  ),
  { viewBoxWidth: 22, viewBoxHeight: 6, defaultStrokeWidth: 0, defaultColor: 'rgba(247,244,239,0.8)' }
);
