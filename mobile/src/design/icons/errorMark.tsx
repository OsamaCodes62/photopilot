import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** Error screen's exclamation mark, inside a 56px circle outline. One path,
 *  two disjoint subpaths: a long stem and a near-zero-length segment for
 *  the dot — the round linecap turns that tiny segment into a solid dot
 *  sized correctly relative to the stroke width. Don't "clean this up" into
 *  a separate Circle; that changes the dot's size/position. */
export const ErrorMarkIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path d="M12 7v7.5M12 17.6v.4" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.7, defaultColor: 'rgba(247,244,239,0.7)' }
);
