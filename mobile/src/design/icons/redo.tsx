import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Brush-mode "Redo" button — the mirror image of undo.tsx's glyph (same
 *  hook, opposite winding, arrowhead on the right instead of the left) so
 *  the two read as a pair sitting stacked in the mask editor's top-right
 *  corner. */
export const RedoIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M20 9H10a5 5 0 000 10H15M16 5L20 9l-4 4"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(247,244,239,0.6)' }
);
