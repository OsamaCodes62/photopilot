// mobile/src/design/components/AnimatedSignedValue.tsx
//
// The Adjust sheet's big "+45", driven by a SharedValue instead of React
// state, so a slider drag updates it without a render.
//
// A TextInput, not a Text: Reanimated can animate a component's PROPS, and
// `text` is a real prop on TextInput's native side while Text's content is
// children, which animatedProps cannot reach. This is the standard "ReText"
// shape. It is `editable={false}` and hidden from the accessibility tree —
// the readout is already announced by the Pressable wrapping it in
// AdjustSheet, and a focusable text field here would be a second, wrong
// stop for a screen reader and a keyboard.
//
// Android's TextInput brings its own padding and underline that Text does
// not, so both are zeroed below; without that the value sits a few pixels
// low and off-centre against the layout this replaces.
import React from 'react';
import { StyleSheet, TextInput } from 'react-native';
import Animated, { useAnimatedProps, useAnimatedStyle } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { type as ramp } from '../type';

const AnimatedTextInput = Animated.createAnimatedComponent(TextInput);

/** The same string AdjustSheet's own formatValue produces, as a worklet so
 *  it can run on the UI thread. Kept identical on purpose: the readout and
 *  the screen-reader announcement must never disagree. */
function formatSigned(value: number): string {
  'worklet';
  const v = Math.round(value);
  return v > 0 ? `+${v}` : `${v}`;
}

interface Props {
  value: SharedValue<number>;
  testID?: string;
  /** The value at mount, for the first frame before any animation has run.
   *  `defaultValue` only seeds an uncontrolled TextInput once, so the caller
   *  must remount this (a `key`) when it starts pointing at a DIFFERENT
   *  parameter; within one parameter the animated prop carries every later
   *  change, including a Reset. */
  initial: number;
  color: string;
  /** Used instead of `color` while the value is exactly zero — the cue that
   *  this parameter is untouched. */
  zeroColor: string;
}

export function AnimatedSignedValue({ value, initial, color, zeroColor, testID }: Props) {
  const animatedProps = useAnimatedProps(
    () => ({ text: formatSigned(value.value) }) as never
  );
  const animatedStyle = useAnimatedStyle(() => ({
    color: Math.round(value.value) === 0 ? zeroColor : color,
  }));

  return (
    <AnimatedTextInput
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      editable={false}
      focusable={false}
      underlineColorAndroid="transparent"
      defaultValue={formatSigned(initial)}
      animatedProps={animatedProps}
      style={[ramp.adjustValue, styles.field, animatedStyle]}
    />
  );
}

const styles = StyleSheet.create({
  field: {
    padding: 0,
    margin: 0,
    textAlign: 'center',
    // Android adds vertical font padding to TextInput that Text does not,
    // which would push the glyphs off the baseline AppText establishes.
    includeFontPadding: false,
  },
});
