// mobile/src/design/components/Skeleton.tsx
//
// A block that breathes while the real thing is on its way. `tone` picks the
// ground it sits on: `light` for paper, `dark` for the stage. Fills its
// parent unless given a size. Under Reduce Motion it is a still block.
import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';
import type { StyleProp, ViewStyle } from 'react-native';
import { colors } from '../colors';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';

export function Skeleton({ tone = 'light', style }: { tone?: 'light' | 'dark'; style?: StyleProp<ViewStyle> }) {
  const reduceMotion = useReduceMotionEnabled();
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, reduceMotion]);

  const opacity = reduceMotion ? 0.8 : pulse.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] });
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { backgroundColor: tone === 'dark' ? colors.photoBox : colors.tileLight, opacity }, style]}
    />
  );
}
