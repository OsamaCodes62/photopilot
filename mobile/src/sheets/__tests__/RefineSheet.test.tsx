import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { TextInput } from 'react-native';
import { RefineSheet } from '../RefineSheet';

describe('RefineSheet', () => {
  it('shows the version label and truncated prompt in the "Refining ..." line', () => {
    const { getByText } = render(
      <RefineSheet
        currentThumbUri="file:///v1.thumb.jpg"
        versionLabel="VERSION 1 OF 1"
        truncatedPrompt="Turn the grey sky into golden…"
        value=""
        onChangeText={jest.fn()}
        onSuggestionPress={jest.fn()}
        onRefine={jest.fn()}
      />
    );
    expect(getByText('Refining VERSION 1 OF 1 · Turn the grey sky into golden…')).toBeTruthy();
    expect(getByText('What next?')).toBeTruthy();
  });

  it('the field is focused on mount (autoFocus), not merely styled as focused', () => {
    const { UNSAFE_getByType } = render(
      <RefineSheet
        currentThumbUri="file:///v1.thumb.jpg"
        versionLabel="VERSION 1 OF 1"
        truncatedPrompt="..."
        value=""
        onChangeText={jest.fn()}
        onSuggestionPress={jest.fn()}
        onRefine={jest.fn()}
      />
    );
    const input = UNSAFE_getByType(TextInput);
    expect(input.props.autoFocus).toBe(true);
  });

  it('all four suggestion chips fire onSuggestionPress with their own text', () => {
    const onSuggestionPress = jest.fn();
    const { getByText } = render(
      <RefineSheet
        currentThumbUri="file:///v1.thumb.jpg"
        versionLabel="VERSION 1 OF 1"
        truncatedPrompt="..."
        value=""
        onChangeText={jest.fn()}
        onSuggestionPress={onSuggestionPress}
        onRefine={jest.fn()}
      />
    );
    for (const label of ['Brighter', 'Warmer light', 'Sharper', 'Less intense']) {
      fireEvent.press(getByText(label));
    }
    expect(onSuggestionPress).toHaveBeenNthCalledWith(1, 'Brighter');
    expect(onSuggestionPress).toHaveBeenNthCalledWith(4, 'Less intense');
  });

  it('fires onRefine from the Refine button', () => {
    const onRefine = jest.fn();
    const { getByText } = render(
      <RefineSheet
        currentThumbUri="file:///v1.thumb.jpg"
        versionLabel="VERSION 1 OF 1"
        truncatedPrompt="..."
        value=""
        onChangeText={jest.fn()}
        onSuggestionPress={jest.fn()}
        onRefine={onRefine}
      />
    );
    fireEvent.press(getByText('Refine'));
    expect(onRefine).toHaveBeenCalledTimes(1);
  });
});
