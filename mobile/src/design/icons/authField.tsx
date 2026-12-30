import React from 'react';
import { Circle, Path, Rect } from 'react-native-svg';
import { svgIcon } from './Icon';

// The email sign-in sheet's field glyphs, drawn from
// Design/design_handoff_sign_in (Sign In.dc.html) path-for-path: the leading
// mail and lock, the password field's show/hide eye, the valid-email tick
// and the inline error mark. 1.5 strokes, like the reference, rather than
// the app's usual 1.7 — they sit inside a 60pt field at 19pt, where the
// heavier weight reads as bold next to the 16.5pt value.

export const MailIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Rect x={1} y={1} width={18} height={14} rx={3.5} stroke={color} strokeWidth={strokeWidth} />
      <Path
        d="M2 3l8 6 8-6"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  { viewBoxWidth: 20, viewBoxHeight: 16, defaultStrokeWidth: 1.5, defaultColor: 'rgba(247,244,239,0.45)' }
);

/** The password field's lock. Not `PadlockIcon`: that one is the Earn
 *  credits row's squarer glyph on a 24 box. */
export const FieldLockIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Rect x={1} y={8} width={16} height={11} rx={3} stroke={color} strokeWidth={strokeWidth} />
      <Path d="M4.5 8V5.5a4.5 4.5 0 0 1 9 0V8" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  { viewBoxWidth: 18, viewBoxHeight: 20, defaultStrokeWidth: 1.5, defaultColor: 'rgba(247,244,239,0.45)' }
);

export const EyeIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path d="M1 8s3.6-7 10-7 10 7 10 7-3.6 7-10 7S1 8 1 8z" stroke={color} strokeWidth={strokeWidth} />
      <Circle cx={11} cy={8} r={3} stroke={color} strokeWidth={strokeWidth} />
    </>
  ),
  { viewBoxWidth: 22, viewBoxHeight: 16, defaultStrokeWidth: 1.5, defaultColor: 'rgba(247,244,239,0.6)' }
);

export const EyeSlashIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Path
        d="M1 9s3.6-7 10-7c1.6 0 3 .4 4.2 1M21 9s-3.6 7-10 7c-1.6 0-3-.4-4.2-1"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      <Path d="M3 17L19 1" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" />
    </>
  ),
  { viewBoxWidth: 22, viewBoxHeight: 18, defaultStrokeWidth: 1.5, defaultColor: 'rgba(247,244,239,0.6)' }
);

/** A filled ember disc with the tick, shown once the email is well-formed. */
export const ValidTickIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Circle cx={9} cy={9} r={9} fill="rgba(194,90,46,0.18)" />
      <Path
        d="M5.5 9.2l2.3 2.3 4.7-4.9"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  { viewBoxWidth: 18, viewBoxHeight: 18, defaultStrokeWidth: 1.7, defaultColor: '#D4703E' }
);

export const AlertCircleIcon = svgIcon(
  ({ strokeWidth, color }) => (
    <>
      <Circle cx={7} cy={7} r={6.3} stroke={color} strokeWidth={strokeWidth} />
      <Path d="M7 3.8v3.6" stroke={color} strokeWidth={strokeWidth + 0.1} strokeLinecap="round" />
      <Circle cx={7} cy={9.9} r={0.85} fill={color} />
    </>
  ),
  { viewBoxWidth: 14, viewBoxHeight: 14, defaultStrokeWidth: 1.3, defaultColor: '#EC7A6E' }
);
