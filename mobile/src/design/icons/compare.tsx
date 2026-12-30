import React from 'react';
import { Path, Rect } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Editor header "toggle compare" button — a photo frame split by a vertical
 *  divider, echoing the stage's own before/after line. Pressing it is the
 *  only way that divider appears (EditorScreen.tsx's compareOn); it is
 *  never shown by default just because there's something to compare. */
export const CompareIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Rect x={3} y={4} width={18} height={16} rx={3} stroke={color} strokeWidth={strokeWidth} />
      <Path d="M12 4v16" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.6, defaultColor: 'rgba(247,244,239,0.85)' }
);
