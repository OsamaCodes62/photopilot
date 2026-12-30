// Render smoke tests. Pixel/44pt/blur-fidelity acceptance is manual-on-device
// per plan/05-milestone-1.md Step 9's own acceptance clause (an accessibility
// inspector reading, not something Jest can assert) — these tests exist to
// catch the other class of bug: a bad import, an undefined token reference, a
// prop threaded to the wrong place, a crash on mount.
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { PrimaryButton } from '../PrimaryButton';
import { TextButton } from '../TextButton';
import { GlassButton } from '../GlassButton';
import { QuickActionChip } from '../QuickActionChip';
import { PromptInput } from '../PromptInput';
import { ValueSlider } from '../ValueSlider';
import { BottomSheet } from '../BottomSheet';
import { Scrim } from '../Scrim';
import { colors } from '../../colors';
import { Platform, StyleSheet, Text, TextInput } from 'react-native';
import { KeyboardEvents } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';

/** BottomSheet reads the safe-area inset (it is `bottom: 0` in an
 *  edge-to-edge window), and useSafeAreaInsets throws without a provider.
 *  A NON-ZERO bottom inset on purpose: a zero one would let the very bug
 *  this guards against — the sheet's last row drawn under Android's
 *  navigation bar — pass unnoticed. */
const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 48 },
};

function withSafeArea(node: React.ReactElement) {
  return <SafeAreaProvider initialMetrics={METRICS}>{node}</SafeAreaProvider>;
}

describe('PrimaryButton', () => {
  it('renders its label and fires onPress when enabled', () => {
    const onPress = jest.fn();
    const { getByText } = render(<PrimaryButton label="Generate" onPress={onPress} />);
    fireEvent.press(getByText('Generate'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not fire onPress when disabled', () => {
    const onPress = jest.fn();
    const { getByText } = render(<PrimaryButton label="Generate" onPress={onPress} disabled />);
    fireEvent.press(getByText('Generate'));
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('TextButton', () => {
  it('renders its label and fires onPress', () => {
    const onPress = jest.fn();
    const { getByText } = render(<TextButton label="Reset" onPress={onPress} />);
    fireEvent.press(getByText('Reset'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe('GlassButton', () => {
  it('renders its children over the blur/tint layers', () => {
    const { getByText } = render(
      <GlassButton blurKey="headerCircle" tint={colors.tray} size={44}>
        <Text>×</Text>
      </GlassButton>
    );
    expect(getByText('×')).toBeTruthy();
  });
});

describe('QuickActionChip', () => {
  it('reflects selected state in its label and fires onPress', () => {
    const onPress = jest.fn();
    const { getByText, rerender } = render(<QuickActionChip label="Select area" onPress={onPress} />);
    fireEvent.press(getByText('Select area'));
    expect(onPress).toHaveBeenCalledTimes(1);

    rerender(<QuickActionChip label="Area selected" onPress={onPress} selected />);
    expect(getByText('Area selected')).toBeTruthy();
  });
});

describe('PromptInput', () => {
  it('shows a rotating placeholder and accepts typed text', () => {
    const onChangeText = jest.fn();
    const { UNSAFE_getByType } = render(<PromptInput value="" onChangeText={onChangeText} />);
    const input = UNSAFE_getByType(TextInput);
    fireEvent.changeText(input, 'Turn this into golden hour');
    expect(onChangeText).toHaveBeenCalledWith('Turn this into golden hour');

    const { getByDisplayValue } = render(<PromptInput value="hello" onChangeText={onChangeText} />);
    expect(getByDisplayValue('hello')).toBeTruthy();
  });

  // The bug this guards: Android's Back hides the soft keyboard without
  // blurring the field, so onBlur never fired and the field stayed grown
  // (photo shrunk, tray lifted) until Done was pressed. Asserted as "blur()
  // is called", not "onBlur fired" — blur() dispatches a native command that
  // has nothing to echo back in a test renderer, so the prop is never
  // reached here; the production onFocus/onBlur wiring is unchanged and is
  // what turns this call into the collapse.
  it("blurs itself when Android hides the keyboard, so Back collapses the field like Done", () => {
    const previousOS = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    const addListener = KeyboardEvents.addListener as jest.Mock;
    addListener.mockClear();

    try {
      const ref = React.createRef<TextInput>();
      const { UNSAFE_getByType } = render(
        <PromptInput ref={ref} value="" onChangeText={jest.fn()} />
      );
      fireEvent(UNSAFE_getByType(TextInput), 'focus');

      const hide = addListener.mock.calls.find(([event]) => event === 'keyboardWillHide');
      expect(hide).toBeTruthy();

      const blur = jest.spyOn(ref.current!, 'blur');
      hide![1]();
      expect(blur).toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { value: previousOS, configurable: true });
    }
  });
});

describe('ValueSlider', () => {
  // `label` became a required prop when the slider was made screen-reader
  // operable (an unnamed adjustable is the defect that change fixed), so
  // both cases now pass one. What's asserted is unchanged.
  it('mounts for both a bipolar range and a zero-at-minimum range without throwing', () => {
    expect(() =>
      render(<ValueSlider label="Warmth" value={-40} min={-100} max={100} onChange={jest.fn()} />)
    ).not.toThrow();
    expect(() =>
      render(<ValueSlider label="Sharpness" value={40} min={0} max={100} onChange={jest.fn()} />)
    ).not.toThrow();
  });
});

describe('BottomSheet', () => {
  it('renders its children regardless of open state (it animates itself off-screen, it does not unmount)', () => {
    const { getByText, rerender } = render(
      withSafeArea(
        <BottomSheet open height={300} onDismiss={jest.fn()}>
          <Text>Sheet content</Text>
        </BottomSheet>
      )
    );
    expect(getByText('Sheet content')).toBeTruthy();

    rerender(
      withSafeArea(
        <BottomSheet open={false} height={300} onDismiss={jest.fn()}>
          <Text>Sheet content</Text>
        </BottomSheet>
      )
    );
    // Still mounted — the assertion this test has always made. It now needs
    // `includeHiddenElements` because a CLOSED sheet hides itself from the
    // accessibility tree (importantForAccessibility / accessibilityElementsHidden,
    // see BottomSheet.tsx): the children are still rendered, they are just no
    // longer swipe-focusable while they sit off-screen and untouchable.
    expect(getByText('Sheet content', { includeHiddenElements: true })).toBeTruthy();
  });

  it('hides its children from the accessibility tree while closed, and exposes them while open', () => {
    const { queryByText, rerender } = render(
      withSafeArea(
        <BottomSheet open height={300} onDismiss={jest.fn()}>
          <Text>Sheet content</Text>
        </BottomSheet>
      )
    );
    expect(queryByText('Sheet content')).toBeTruthy();

    rerender(
      withSafeArea(
        <BottomSheet open={false} height={300} onDismiss={jest.fn()}>
          <Text>Sheet content</Text>
        </BottomSheet>
      )
    );
    expect(queryByText('Sheet content')).toBeNull();
  });
  it('grows by the safe-area inset and pads it, so its last row clears the Android nav bar', () => {
    // The Adjust sheet's Crop/Rotate/Flip row was drawn directly on top of
    // back/home/recents on a 3-button Android device: the sheet is
    // `bottom: 0` in an edge-to-edge window and took `height` literally.
    // A caller states the height its CONTENT needs; the inset is added here.
    const { getByTestId } = render(
      withSafeArea(
        <BottomSheet open height={300} onDismiss={jest.fn()} testID="sheet">
          <Text>Sheet content</Text>
        </BottomSheet>
      )
    );
    const style = StyleSheet.flatten(getByTestId('sheet').props.style);
    expect(style.height).toBe(300 + METRICS.insets.bottom);
    expect(style.paddingBottom).toBe(METRICS.insets.bottom);
  });
});

describe('Scrim', () => {
  it('fires onPress when tapped', () => {
    const onPress = jest.fn();
    const { getByTestId } = render(<Scrim visible onPress={onPress} />);
    fireEvent.press(getByTestId('scrim'));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
