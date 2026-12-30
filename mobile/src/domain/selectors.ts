// mobile/src/domain/selectors.ts
// One choke point per question, exactly as PhotoLab's `getDisplayUri()` did —
// same discipline, different answer. See plan/04-data-model.md §2.1.
import type { Adjustments, Geometry, ImageVersion, Project } from './types';
import { NEUTRAL_ADJUSTMENTS } from './types';

export function originalVersion(p: Project): ImageVersion {
  return p.versions[0];
}

export function activeVersion(p: Project): ImageVersion {
  return p.versions[Math.min(Math.max(p.activeVersionIndex, 0), p.versions.length - 1)];
}

/** The path the CANVAS should draw for a version — the `stage` derivative
 *  where there is one, the full-resolution file where there is not.
 *
 *  One choke point, in the same spirit as the rest of this file, so no
 *  screen ever decides for itself which tier to draw. Save, Share and Export
 *  deliberately do NOT come through here: they read `version.path` directly,
 *  because a rendering derivative must never become the thing that leaves
 *  the app (ADR-003 §C6 A1).
 *
 *  The fallback covers versions written before the stage tier existed. They
 *  render correctly and pay the full-resolution decode, which is the old
 *  behaviour, not a new bug. */
export function stageRelativePath(v: ImageVersion): string {
  return v.stagePath ?? v.path;
}

export function liveVersions(p: Project): ImageVersion[] {
  return p.versions.filter((v) => v.prunedAt === null);
}

export function editCount(p: Project): number {
  return liveVersions(p).length - 1;
}

/** 'ORG' | 'V1' | 'V2' … for the rail tag strip. */
export function versionTag(_p: Project, index: number): string {
  return index === 0 ? 'ORG' : `V${index}`;
}

/** design_handoff_photopilot README §5's "VERSION 1 OF 2" example is wrong
 *  (plan/05-milestone-1.md Step 24) — the denominator counts EDITS and
 *  excludes the original, so after one edit this reads "VERSION 1 OF 1",
 *  which README §6 confirms. `versions.length` here, not liveVersions(p)'s
 *  length: a pruned-but-not-yet-GC'd version still counted as an edit that
 *  happened, for this label's purposes. */
export function versionLabel(p: Project, index: number): string {
  if (index === 0) return 'ORIGINAL';
  return `VERSION ${index} OF ${p.versions.length - 1}`;
}

/** Reset (Step 22) dims to bone-30 and stops doing anything once nothing is
 *  actually changed — this is what "nothing changed" means: all nine
 *  design-integer adjustments AND the rotation AND both flip axes AND the
 *  crop are at their neutral value. */
export function adjustmentsAreNeutral(
  adjustments: Adjustments,
  rotate: Geometry['rotate'],
  flipH: boolean = false,
  hasCrop: boolean = false,
  flipV: boolean = false
): boolean {
  return (
    rotate === 0 &&
    !flipH &&
    !flipV &&
    !hasCrop &&
    adjustments.brightness === NEUTRAL_ADJUSTMENTS.brightness &&
    adjustments.contrast === NEUTRAL_ADJUSTMENTS.contrast &&
    adjustments.highlights === NEUTRAL_ADJUSTMENTS.highlights &&
    adjustments.shadows === NEUTRAL_ADJUSTMENTS.shadows &&
    adjustments.saturation === NEUTRAL_ADJUSTMENTS.saturation &&
    adjustments.vibrance === NEUTRAL_ADJUSTMENTS.vibrance &&
    adjustments.warmth === NEUTRAL_ADJUSTMENTS.warmth &&
    adjustments.tint === NEUTRAL_ADJUSTMENTS.tint &&
    adjustments.sharpness === NEUTRAL_ADJUSTMENTS.sharpness
  );
}

/** Whether the currently-shown photo differs from the untouched original —
 *  an AI edit (activeVersionIndex > 0) or a live adjustment/rotate/flip/
 *  crop. This is what makes the stage comparable: EditorScreen.tsx mounts
 *  PhotoStage's BeforeAfterSlider automatically once this is true, so
 *  long-press-to-peek at the original (and the ORIGINAL/AFTER corner tags)
 *  always work with no extra tap. The PERSISTENT draggable divider is the
 *  one thing still gated behind an explicit press of the header's compare
 *  icon — see EditorScreen.tsx's compareOn/dividerEnabled. */
export function hasEdits(p: Project): boolean {
  return (
    p.activeVersionIndex > 0 ||
    !adjustmentsAreNeutral(
      p.adjustments,
      p.geometry.rotate,
      p.geometry.flipH,
      p.geometry.crop !== null,
      p.geometry.flipV
    )
  );
}
