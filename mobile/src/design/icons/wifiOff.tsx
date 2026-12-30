import React from 'react';
import { Circle, Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The offline banner's glyph (Design/design_handoff_template_upload_flow
 *  1n/1o): three Wi-Fi arcs with a slash through them. The dot is filled,
 *  like the handoff's own markup. */
export const WifiOffIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path
        d="M2 8.5a15 15 0 0 1 4.5-2.7M10 5.1A15 15 0 0 1 22 8.5M5 12a10 10 0 0 1 3.4-1.9M15.5 10.6A10 10 0 0 1 19 12M8.5 15.5a5 5 0 0 1 7 0M3 3l18 18"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Circle cx={12} cy={19} r={1} fill={color} />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.8, defaultColor: '#E5873F' }
);
