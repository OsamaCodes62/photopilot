import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

/** The guided editor's "Edit as text" link (Design/
 *  design_handoff_template_upload_flow 1e) — the same pen-and-baseline shape
 *  as the handoff's restyled Select area pill. */
export const PencilIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <Path
      d="M15.5 4.5l4 4-9 9-4 1 1-4zM4 20.5h6"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth: 1.8, defaultColor: 'rgba(247,244,239,0.75)' }
);
