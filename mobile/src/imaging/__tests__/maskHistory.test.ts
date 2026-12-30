import { clearMaskHistory, commitStroke, EMPTY_MASK_HISTORY, redoStroke, undoStroke } from '../maskHistory';
import type { MaskStroke } from '../../domain/types';

const strokeA: MaskStroke = { pts: [[0, 0]], r: 0.1, erase: false };
const strokeB: MaskStroke = { pts: [[0.5, 0.5]], r: 0.1, erase: false };

describe('maskHistory', () => {
  it('commitStroke appends and clears any redo stack', () => {
    const afterA = commitStroke(EMPTY_MASK_HISTORY, strokeA);
    const undone = undoStroke(afterA);
    expect(undone.redoStack).toEqual([strokeA]);

    const afterB = commitStroke(undone, strokeB);
    expect(afterB.strokes).toEqual([strokeB]);
    expect(afterB.redoStack).toEqual([]); // painting something new abandons the redo branch
  });

  it('undoStroke moves the last stroke to the redo stack', () => {
    const state = commitStroke(commitStroke(EMPTY_MASK_HISTORY, strokeA), strokeB);
    const undone = undoStroke(state);
    expect(undone.strokes).toEqual([strokeA]);
    expect(undone.redoStack).toEqual([strokeB]);
  });

  it('undoStroke on an empty history is a no-op (same reference)', () => {
    expect(undoStroke(EMPTY_MASK_HISTORY)).toBe(EMPTY_MASK_HISTORY);
  });

  it('redoStroke replays the most recently undone stroke', () => {
    const state = commitStroke(EMPTY_MASK_HISTORY, strokeA);
    const undone = undoStroke(state);
    const redone = redoStroke(undone);
    expect(redone.strokes).toEqual([strokeA]);
    expect(redone.redoStack).toEqual([]);
  });

  it('redoStroke with nothing to redo is a no-op (same reference)', () => {
    const state = commitStroke(EMPTY_MASK_HISTORY, strokeA);
    expect(redoStroke(state)).toBe(state);
  });

  it('clearMaskHistory resets both stacks', () => {
    const state = commitStroke(commitStroke(EMPTY_MASK_HISTORY, strokeA), strokeB);
    expect(clearMaskHistory()).toEqual({ strokes: [], redoStack: [] });
    expect(clearMaskHistory()).not.toBe(state);
  });
});
