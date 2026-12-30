// New for the Home header's "upgrade to Pro" affordance — not part of the
// original design handoff's ~25-glyph set, so there is no prototype pixel
// reference to match. Built to the same contract as every other stroked
// glyph here (round caps/joins, 1.6-1.9px default) rather than the one-off
// filled sparkle. A classic faceted-gem outline: top edge, two shoulder
// points, one bottom tip, plus the girdle line and the two crown facets.
import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

export const DiamondIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M6 4L2 10L12 20L22 10L18 4H6Z M2 10H22M6 4L12 10L18 4"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: '#C25A2E' }
);
