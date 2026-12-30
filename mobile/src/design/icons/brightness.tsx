import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor tool row "Light" — a sun: ring plus eight short rays. */
export const BrightnessIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Circle cx={12} cy={12} r={4} stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
