import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { HistorySheet } from '../HistorySheet';
import type { HistoryRowData } from '../HistorySheet';

function makeRows(): HistoryRowData[] {
  return [
    { id: 'v0', thumbUri: 'file:///original.thumb.jpg', label: 'Original', meta: 'KEPT FOREVER', isCurrent: false, canDelete: false },
    { id: 'v1', thumbUri: 'file:///v1.thumb.jpg', label: 'Warmer light', meta: 'STEP 1 · JUST NOW', isCurrent: false, canDelete: true },
    { id: 'v2', thumbUri: 'file:///v2.thumb.jpg', label: 'Golden hour sky', meta: 'STEP 2 · JUST NOW', isCurrent: true, canDelete: true },
  ];
}

describe('HistorySheet', () => {
  it('lists one row per version, after three generations that is four rows total', () => {
    const rows: HistoryRowData[] = [
      ...makeRows(),
      { id: 'v3', thumbUri: 'file:///v3.thumb.jpg', label: 'One more edit', meta: 'STEP 3 · JUST NOW', isCurrent: false, canDelete: true },
    ];
    const { getByText } = render(<HistorySheet rows={rows} onGoBack={jest.fn()} />);
    expect(getByText('Original')).toBeTruthy();
    expect(getByText('Warmer light')).toBeTruthy();
    expect(getByText('Golden hour sky')).toBeTruthy();
    expect(getByText('One more edit')).toBeTruthy();
  });

  it('the current row reads "Showing" instead of offering "Go back"', () => {
    const { getByText, queryAllByText } = render(<HistorySheet rows={makeRows()} onGoBack={jest.fn()} />);
    expect(getByText('Showing')).toBeTruthy();
    // Two non-current rows (Original, Warmer light) each offer "Go back".
    expect(queryAllByText('Go back').length).toBe(2);
  });

  it('tapping "Go back" reports the row index it was pressed on', () => {
    const onGoBack = jest.fn();
    const { getAllByText } = render(<HistorySheet rows={makeRows()} onGoBack={onGoBack} />);
    const goBackButtons = getAllByText('Go back');
    fireEvent.press(goBackButtons[1]); // "Warmer light", index 1
    expect(onGoBack).toHaveBeenCalledWith(1);
  });

  it('always shows the footer note about the original being kept', () => {
    const { getByText } = render(<HistorySheet rows={makeRows()} onGoBack={jest.fn()} />);
    expect(getByText('Your original photo is always kept. Tap any step to go back to it.')).toBeTruthy();
  });

  it('offers Delete on a deletable non-current row and reports its version id', () => {
    const onDelete = jest.fn();
    const { getByText } = render(<HistorySheet rows={makeRows()} onGoBack={jest.fn()} onDelete={onDelete} />);
    fireEvent.press(getByText('Delete'));
    expect(onDelete).toHaveBeenCalledWith('v1');
  });

  it('never offers Delete on the original row, even when onDelete is supplied', () => {
    const { queryAllByText } = render(<HistorySheet rows={makeRows()} onGoBack={jest.fn()} onDelete={jest.fn()} />);
    // Only "Warmer light" (v1) is both non-current and canDelete; the
    // original (v0) is non-current too but canDelete is false for it.
    expect(queryAllByText('Delete').length).toBe(1);
  });

  it('offers no Delete action at all when the caller supplies no onDelete', () => {
    const { queryAllByText } = render(<HistorySheet rows={makeRows()} onGoBack={jest.fn()} />);
    expect(queryAllByText('Delete').length).toBe(0);
  });
});
