// The brand's AI marker — filled, not stroked, unlike every other glyph in
// this set. Used 7 times (Home/editor credit chips, quick-action chips,
// Generate/Refine buttons, the FREE PLAN badge); the Generate/Refine buttons
// need a dynamic fill (full ember-ink enabled, dimmed bone disabled), so
// `color` has a default but every dynamic call site overrides it.
import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

export const SparkleIcon = svgIcon(
  ({ color }) => <Path d="M12 2.5l2.1 6.2 6.4 2.1-6.4 2.1L12 19.5l-2.1-6.6L3.5 10.8l6.4-2.1z" fill={color} />,
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 0, defaultColor: '#C25A2E' }
);
