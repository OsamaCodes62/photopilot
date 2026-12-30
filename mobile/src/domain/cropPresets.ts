// mobile/src/domain/cropPresets.ts
//
// The ratios the crop frame can take, and nothing else. Choosing WHICH part
// of the photo the frame sits over belongs to imaging/CropScreen.tsx, and
// the maths for it to imaging/cropGeometry.ts — this module is the list.
//
// It used to also own `centeredCropRect`/`cropRectForPreset`, which built a
// rect centred on the photo, because a centred rect was the only kind the
// app could produce: pick a ratio, get the middle of the photo at that
// ratio, with no say in it. Both are gone rather than left exported with no
// callers — ADR-003 §C4 listed "full interactive zoom-and-reposition crop"
// as work with no owner, and CropScreen.tsx is that work, so the centred
// shortcut has nothing left to do. `git log` has them if the ratio maths is
// ever wanted again.
//
// The rect the user ends up with is still expressed as source-fractions (see
// domain/types.ts's NormalisedRect), still the same coordinate space
// Rotate/Flip leave untouched, and crop is still applied to the image BEFORE
// flip/rotate in PhotoStage.tsx/BeforeAfterSlider.tsx — cropping a print
// before turning it over or standing it on its side. What changed is only
// that x and y can now be anything, not just whatever centres the rect.

export type CropPresetKey = 'free' | 'square' | 'portrait' | 'landscape' | 'story';

// Display order in the ratio strip, "Original" (free) first.
export const PRESET_ORDER: CropPresetKey[] = ['free', 'square', 'portrait', 'landscape', 'story'];

/** null = Original. In the preset-only era that meant "no crop at all"; it
 *  now means "a frame at the photo's own aspect", which you can still zoom
 *  into — a tighter version of the original composition is one of the two
 *  things the interactive crop exists for. Others are width:height. */
export const PRESET_ASPECT: Record<CropPresetKey, number | null> = {
  free: null,
  square: 1 / 1,
  portrait: 4 / 5,
  landscape: 16 / 9,
  story: 9 / 16,
};
