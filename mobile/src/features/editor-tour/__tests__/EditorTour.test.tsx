import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { EDITOR_TOUR_STEPS, EditorTour } from '../EditorTour';
import { hasSeenEditorTour, markEditorTourSeen } from '../tourStorage';

describe('EditorTour', () => {
  it('walks both tips in order, each with its clip, then finishes', () => {
    const onDone = jest.fn();
    const { getByText, queryByText, getAllByTestId } = render(
      <EditorTour trayHeight={200} bottomInset={20} onDone={onDone} />,
    );

    expect(getByText('Describe any change')).toBeTruthy();
    expect(getByText('TIP 1 OF 2')).toBeTruthy();
    // Decorative, so hidden from accessibility: opt in to find it.
    // Both clips mount up front (the next one preloads); only one is visible.
    expect(getAllByTestId('video-view', { includeHiddenElements: true })).toHaveLength(2);

    fireEvent.press(getByText('Next'));
    expect(getByText('Change just one part')).toBeTruthy();
    // The last tip has no Skip: Got it is the only way on.
    expect(queryByText('Skip')).toBeNull();
    expect(onDone).not.toHaveBeenCalled();

    fireEvent.press(getByText('Got it'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('can be skipped from the first tip', () => {
    const onDone = jest.fn();
    const { getByText } = render(<EditorTour trayHeight={200} bottomInset={0} onDone={onDone} />);
    fireEvent.press(getByText('Skip'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('teaches the two things the app does: describe an edit, and change one area', () => {
    expect(EDITOR_TOUR_STEPS.map((s) => s.key)).toEqual(['describe', 'area']);
  });
});

describe('tourStorage', () => {
  beforeEach(() => AsyncStorage.clear());

  it('remembers that the tour was seen', async () => {
    expect(await hasSeenEditorTour()).toBe(false);
    await markEditorTourSeen();
    expect(await hasSeenEditorTour()).toBe(true);
  });

  it('keeps its flag under the @photopilot/ prefix the account wipe clears', async () => {
    await markEditorTourSeen();
    const keys = await AsyncStorage.getAllKeys();
    expect(keys.every((k) => k.startsWith('@photopilot/'))).toBe(true);
  });
});
