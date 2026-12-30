// mobile/src/design/profile/HeaderGlow.tsx
//
// The Profile and Account screens' 420pt warm header
// (Design/design_handoff_profile), as three stacked layers, top to bottom:
//   1. radial-gradient(90% 70% at 85% 0%, #EFA27A -> transparent 60%)
//   2. radial-gradient(80% 60% at 0% 10%, #F3CFB5 -> transparent 65%)
//   3. linear-gradient(180deg, #F6DCC9 -> #f5f2ed)
// SVG rather than LinearGradient because two of the three are radial.
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';
import { P } from './tokens';

export const HEADER_GLOW_HEIGHT = 420;

export function HeaderGlow() {
  return (
    <View pointerEvents="none" style={styles.wrap} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id="pp-base" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={P.blush} />
            <Stop offset="1" stopColor={P.paper} />
          </LinearGradient>
          <RadialGradient id="pp-apricot" cx="0%" cy="10%" rx="80%" ry="60%" fx="0%" fy="10%" gradientUnits="objectBoundingBox">
            <Stop offset="0" stopColor={P.apricot} stopOpacity={1} />
            <Stop offset="0.65" stopColor={P.apricot} stopOpacity={0} />
          </RadialGradient>
          <RadialGradient id="pp-peach" cx="85%" cy="0%" rx="90%" ry="70%" fx="85%" fy="0%" gradientUnits="objectBoundingBox">
            <Stop offset="0" stopColor={P.peach} stopOpacity={1} />
            <Stop offset="0.6" stopColor={P.peach} stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#pp-base)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#pp-apricot)" />
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#pp-peach)" />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 0, left: 0, right: 0, height: HEADER_GLOW_HEIGHT },
});
