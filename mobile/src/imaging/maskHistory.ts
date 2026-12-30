// mobile/src/imaging/maskHistory.ts
//
// Pure undo/redo transitions for the brush mask screen (design_handoff_
// brush_mask_edit_flow/README.md's §Interactions: "Strokes are undoable
// individually (undo/redo stack... keep the stack while the mask exists so
// re-entering the mode can still undo)"). Deliberately NOT a React hook or a
// Zustand slice — BrushMaskScreen.tsx owns the state (two arrays,
// EditorScreen.tsx-level so they survive the mode closing and reopening);
// this file is just the four state transitions, kept pure so they're testable
// without mounting anything Skia.
//
// Standard undo/redo semantics: committing a fresh stroke clears the redo
// stack (the usual editor rule — you can't redo a branch you've abandoned by
// painting something new). Undo/redo themselves are no-ops (return the exact
// same object) when there's nothing to move, so a caller can cheaply check
// `next === state` to know nothing changed.
import type { MaskStroke } from '../domain/types';

export interface MaskHistoryState {
  readonly strokes: readonly MaskStroke[];
  readonly redoStack: readonly MaskStroke[];
}

export const EMPTY_MASK_HISTORY: MaskHistoryState = { strokes: [], redoStack: [] };

export function commitStroke(state: MaskHistoryState, stroke: MaskStroke): MaskHistoryState {
  return { strokes: [...state.strokes, stroke], redoStack: [] };
}

export function undoStroke(state: MaskHistoryState): MaskHistoryState {
  if (state.strokes.length === 0) return state;
  const last = state.strokes[state.strokes.length - 1];
  return {
    strokes: state.strokes.slice(0, -1),
    redoStack: [...state.redoStack, last],
  };
}

export function redoStroke(state: MaskHistoryState): MaskHistoryState {
  if (state.redoStack.length === 0) return state;
  const last = state.redoStack[state.redoStack.length - 1];
  return {
    strokes: [...state.strokes, last],
    redoStack: state.redoStack.slice(0, -1),
  };
}

export function clearMaskHistory(): MaskHistoryState {
  return EMPTY_MASK_HISTORY;
}
