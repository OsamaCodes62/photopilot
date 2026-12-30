// mobile/src/design/components/LoadingLine.tsx
//
// A hairline with a short ember segment that slides along it, forever: the
// quiet "something is still arriving" for a category whose templates are
// still downloading. Replaces a spinner and "Loading…" beside the heading.
// Under Reduce Motion it holds still at half the line.
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import type { StyleProp, ViewProps, ViewStyle } from 'react-native';
import { colors } from '../colors';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';

const SEGMENT = 0.38;

export function LoadingLine({ style, ...rest }: ViewProps & { style?: StyleProp<ViewStyle> }) {
  const reduceMotion = useReduceMotionEnabled();
  const [width, setWidth] = useState(0);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion || width === 0) return;
    progress.setValue(0);
    const loop = Animated.loop(
      Animated.timing(progress, { toValue: 1, duration: 1400, easing: Easing.inOut(Easing.quad), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [progress, reduceMotion, width]);

  const segment = width * SEGMENT;
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-segment, width] });

  return (
    <View {...rest} style={[styles.track, style]} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <Animated.View
        style={[
          styles.segment,
          { width: segment },
          reduceMotion ? { transform: [{ translateX: width * 0.31 }] } : { transform: [{ translateX }] },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: { height: 2, borderRadius: 1, overflow: 'hidden', backgroundColor: colors.inkHairline },
  segment: { height: 2, borderRadius: 1, backgroundColor: colors.ember },
});
