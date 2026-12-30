// mobile/src/design/components/PaywallPromoClip.tsx
//
// The paywall's full-bleed promo clip, per
// Design/design_handoff_paywall_rn/README.md § "Promo clip".
//
// Absolutely positioned edge to edge from the top, BEHIND the header and
// headline (zIndex 0; every foreground block sits at zIndex 2). It does not
// occupy layout space — that is what lets the four plan rows and the CTA all
// fit without a scroll view.
//
// The bottom fade is a real gradient down to the SOLID background colour, not
// an opacity on the media. The handoff is explicit about this: dimming the
// video instead leaves the headline sitting on moving detail at partial
// contrast.
//
// VIDEO: a muted, looping MP4 (`video`), played by LoopingVideo, which owns
// the handoff's pause-on-blur and Reduce Motion behaviour. A still (`source`)
// still works, and with neither the handoff's striped placeholder shows.
import React from 'react';
import { StyleSheet, View } from 'react-native';
import type { ImageSourcePropType } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { AppText } from './AppText';
import { LoopingVideo } from './LoopingVideo';
import { paywall, paywallGradients } from '../colors';

interface PaywallPromoClipProps {
  /** The bundled creative. Undefined until it is delivered — the striped
   *  placeholder stands in, which is the handoff's own empty state. */
  source?: ImageSourcePropType;
  /** The bundled promo clip, a `require` of an MP4. Wins over `source`. */
  video?: number;
  /** Plays while true: the paywall passes whether it is the focused screen. */
  active?: boolean;
  /** Clip height in points. 430 in layout 5a, 500 in 5b. */
  height: number;
  /** Fade height in points. 260 in 5a, 300 in 5b. */
  fadeHeight: number;
}

/** Offsets for the placeholder's 135° stripes — the handoff draws this as a
 *  `repeating-linear-gradient`, which RN has no equivalent for, so discrete
 *  rotated bars are the closest honest translation. */
const STRIPES = Array.from({ length: 44 }, (_, i) => i * 20 - 200);

export function PaywallPromoClip({ source, video, active = true, height, fadeHeight }: PaywallPromoClipProps) {
  return (
    <View
      // The handoff: "the video is accessibilityElementsHidden".
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[styles.clip, { height }]}
    >
      {video !== undefined ? (
        <View style={styles.videoGround}>
          <LoopingVideo source={video} active={active} style={StyleSheet.absoluteFill} />
        </View>
      ) : source ? (
        <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" transition={220} />
      ) : (
        <View style={styles.placeholder}>
          {STRIPES.map((left) => (
            <View key={left} style={[styles.stripe, { left }]} />
          ))}
          <AppText variant="pwQuota" color={paywall.textMeta} style={styles.placeholderLabel}>
            PROMO CLIP · 9:16
          </AppText>
        </View>
      )}
      <LinearGradient
        colors={paywallGradients.clipFade}
        // Solid for the last 12%, so the clip's bottom edge (which sits
        // inside that band) never shows as a seam against the background.
        locations={[0, 0.42, 0.88]}
        style={[styles.fade, { height: fadeHeight }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  clip: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 0,
    overflow: 'hidden',
  },
  placeholder: {
    ...StyleSheet.absoluteFillObject,
    // "While the video loads, show the flat #111113 fill — never a spinner."
    backgroundColor: paywall.clipFill,
    overflow: 'hidden',
  },
  // The flat fill under the clip until its first frame decodes, per the
  // handoff: "show the flat #111113 fill — never a spinner".
  //
  // Stops a few points short of the clip's bottom: the video surface's last
  // pixel row otherwise lands exactly on the edge and shows as a thin line
  // under the fade. Inset, the edge sits under the fade's solid end.
  videoGround: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 6,
    backgroundColor: paywall.clipFill,
    overflow: 'hidden',
  },
  stripe: {
    position: 'absolute',
    top: -300,
    bottom: -300,
    width: 10,
    backgroundColor: '#17181B',
    transform: [{ rotate: '45deg' }],
  },
  placeholderLabel: {
    position: 'absolute',
    top: 120,
    left: 0,
    right: 0,
    textAlign: 'center',
  },
  fade: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    // Explicitly above the clip: Android draws the video's TextureView over
    // a later sibling without an elevation, which left the clip bright down
    // to a hard edge behind the plan rows.
    zIndex: 1,
    elevation: 1,
  },
});
