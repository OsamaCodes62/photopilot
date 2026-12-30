// mobile/src/design/icons/profile.tsx
//
// The Profile redesign's glyphs (Design/design_handoff_profile): the row
// tiles, the photo options, the gear, the camera badge and the sign-out
// arrow. All 24×24 strokes with round caps, the same as the rest of the set;
// the paths are the handoff's own, except the gear and the sign-out arrow,
// which it leaves to "SF Symbols for gear, camera, trash" — drawn here as
// strokes so they sit in the same weight as their neighbours on Android too.
import React from 'react';
import { Path } from 'react-native-svg';
import { svgIcon } from './Icon';

function strokeGlyph(d: string, defaultStrokeWidth = 1.7) {
  return svgIcon(
    ({ strokeWidth, color }) => (
      <Path d={d} stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" />
    ),
    { viewBoxWidth: 24, viewBoxHeight: 24, defaultStrokeWidth, defaultColor: '#1A1815' }
  );
}

export const StarIcon = strokeGlyph('M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z');
export const GiftIcon = strokeGlyph(
  'M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7c-1-2.5-2.5-4-4-4a2 2 0 0 0 0 4M12 7c1-2.5 2.5-4 4-4a2 2 0 0 1 0 4'
);
export const RestoreIcon = strokeGlyph('M4 12a8 8 0 1 0 2.3-5.7M4 4v4h4');
export const PersonIcon = strokeGlyph('M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0');
export const ShieldIcon = strokeGlyph('M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z');
export const DocIcon = strokeGlyph('M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5');
export const ProfileCameraIcon = strokeGlyph(
  'M3 8a2 2 0 0 1 2-2h2l2-2.5h6L17 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z'
);
export const LibraryIcon = strokeGlyph('M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01');
export const SparklesIcon = strokeGlyph(
  'M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z'
);
export const TrashIcon = strokeGlyph('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13');
export const SignOutIcon = strokeGlyph('M10 17l5-5-5-5M15 12H3M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4');
export const GearIcon = strokeGlyph(
  'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
  1.6
);
