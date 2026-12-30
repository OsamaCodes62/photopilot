// mobile/src/sheets/types.ts
//
// Seven sheets, per the design's own state block (ADR-003 row 20) — no
// "none" member; the absence of a sheet is `null` at the call site, not a
// string in this union.
export type SheetKind = 'import' | 'adjust' | 'advanced' | 'refine' | 'history' | 'export' | 'menu';

/** Step 20's rule: Adjust and More tools (advanced) have NO scrim — the
 *  photo insets to make room for them instead (see imaging/stageLayout.ts's
 *  stagePadBottom). Every other sheet dims the whole screen behind it. */
export function sheetShowsScrim(sheet: SheetKind | null): boolean {
  return sheet !== null && sheet !== 'adjust' && sheet !== 'advanced';
}

/** The screen-reader name for each sheet. Lives here rather than in each
 *  host screen because Editor and Result mount the same sheets from the
 *  same union, and BottomSheet.tsx deliberately has no sheet-type
 *  awareness of its own — so the one place that already knows every
 *  SheetKind is this module. Used for both the sheet container's own
 *  accessibilityLabel and its scrim's "Close <sheet>". */
export const SHEET_TITLE: Record<SheetKind, string> = {
  import: 'Import a photo',
  adjust: 'Adjust',
  advanced: 'More tools',
  refine: 'Refine this edit',
  history: 'Edit history',
  export: 'Export',
  menu: 'More options',
};
