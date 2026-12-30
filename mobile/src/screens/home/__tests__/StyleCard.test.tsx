// A template from the catalogue has one picture and no "before". Its card in a
// before/after row (wide, compare) used to draw an empty striped half beside
// it; now the one picture fills the card, and a real pair still splits.
import React from 'react';
import { render } from '@testing-library/react-native';
import type { Style } from '../../../domain/styleCatalog';

jest.mock('../../../design/components/PlaceholderImage', () => {
  const { View } = require('react-native');
  return {
    PlaceholderImage: ({ uri, tone }: { uri: string | null; tone: string }) => (
      <View testID={`picture-${tone}`} accessibilityLabel={String(uri)} />
    ),
  };
});
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));

import { StyleCard } from '../StyleCard';

const base: Style = {
  id: 'a',
  name: 'A',
  description: 'd',
  prompt: 'p',
  beforeUri: null,
  afterUri: 'file:///after.webp',
  heroUri: null,
  exampleUris: [],
  creditCost: 20,
  pro: false,
};

describe('StyleCard in a before/after row', () => {
  it.each(['wide', 'compare'] as const)('%s: one picture fills the card when there is no before', (layout) => {
    const { queryAllByTestId } = render(<StyleCard layout={layout} style={base} onPress={() => undefined} />);
    expect(queryAllByTestId(/^picture-/)).toHaveLength(1);
    expect(queryAllByTestId('picture-before')[0].props.accessibilityLabel).toBe('file:///after.webp');
  });
  it.each(['wide', 'compare'] as const)('%s: a real pair is still split', (layout) => {
    const pair = { ...base, beforeUri: 'file:///before.webp' };
    const { queryAllByTestId } = render(<StyleCard layout={layout} style={pair} onPress={() => undefined} />);
    expect(queryAllByTestId('picture-before')[0].props.accessibilityLabel).toBe('file:///before.webp');
    expect(queryAllByTestId('picture-after')[0].props.accessibilityLabel).toBe('file:///after.webp');
  });
});
