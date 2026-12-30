import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Result screen "History" text button. The history sheet's own rows and
 *  the "Edit history" menu row have no icon (thumbnails/text only), so this
 *  is the glyph's only use. */
export const HistoryIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M4 6h16M4 12h16M4 18h9"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(247,244,239,0.6)' }
);
