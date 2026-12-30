// mobile/src/design/components/PlaceholderImage.tsx
//
// Every image slot in the style gallery, drawn as the design handoff's own
// hatched rectangle until real art exists.
//
// `Design/design_handoff_home_rn/README.md` §"Assets still needed" lists
// three masters per style (before 1200x1600, after 1200x1600, hero
// 1200x1800) and none of them have been delivered. The handoff draws every
// one of those slots as a hatched rectangle, and this is that hatch: two
// stripes at 45 degrees, `colors.hatch`'s stop pair, optionally captioned
// with what the slot expects so a missing master is legible as a missing
// master rather than as a broken image.
//
// This is NOT the loading state. When a style has a real `uri`, expo-image
// renders it and the handoff's loading treatment is a flat `tileLight` (on
// paper) or `photoBox` (on stage) fill — see `placeholderContentFit` below.
// A spinner is explicitly ruled out. Delete the hatch path, and
// `colors.hatch` with it, once the last master lands.
import React from 'react';
import { StyleSheet, View, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import Svg, { Defs, Path, Pattern, Rect } from 'react-native-svg';
import { colors, hatch } from '../colors';
import { AppText } from './AppText';

export type HatchTone = keyof Pick<typeof hatch, 'before' | 'after' | 'dark'>;

/** The pattern tile, in points. `hatch.period` is the stripe cycle measured
 *  PERPENDICULAR to the stripes (the handoff's CSS
 *  `repeating-linear-gradient(135deg, ... 0 9px, ... 9px 18px)`); at 45
 *  degrees the tile that repeats it along an axis is that times root two. */
const TILE = hatch.period * Math.SQRT2;

interface PlaceholderImageProps {
  /** The delivered master, or null while one is still outstanding. */
  uri: string | null;
  /** Which stripe pair to draw. `after` is a shade warmer than `before` so a
   *  split before/after card reads as two images rather than one. */
  tone?: HatchTone;
  /** e.g. "STYLE\n900x1200" — the handoff labels its larger slots with the
   *  master they want. Omit on slots too small to read one. */
  label?: string;
  style?: ViewStyle;
  /** `cover` fills the slot (cards); `contain` shows the whole image on the
   *  slot's dark ground — Template upload's reference card, where cropping
   *  the reference would hide what the template actually produces. */
  fit?: 'cover' | 'contain';
}

/** Memoised: the hatch it draws for a missing image is an SVG pattern, and a
 *  parent re-render used to re-diff every one of them on Home. */
export const PlaceholderImage = React.memo(function PlaceholderImage({
  uri,
  tone = 'before',
  label,
  style,
  fit = 'cover',
}: PlaceholderImageProps) {
  const dark = tone === 'dark';

  if (uri) {
    // Wrapped rather than styled directly: `style` is a ViewStyle (it is the
    // same prop the hatch branch below takes), and expo-image's own style
    // prop is an ImageStyle, which is narrower.
    return (
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        // The handoff's loading rule: the flat tile shows THROUGH the image
        // while it decodes, and that is the whole loading state — never a
        // spinner.
        style={[styles.fill, { backgroundColor: dark ? colors.photoBox : colors.tileLight }, style]}
      >
        <Image source={{ uri }} style={styles.fill} contentFit={fit} transition={120} />
      </View>
    );
  }

  const [base, stripe] = hatch[tone];
  const patternId = `hatch-${tone}`;

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.fill, style]}
    >
      <Svg width="100%" height="100%">
        <Defs>
          {/* Three parallel bands of the family y = -x + c, at c = 0, TILE
              and 2*TILE — the one through the middle of the tile and the two
              that clip its opposite corners, which is what makes the hatch
              tile seamlessly. Each is drawn at full length so its end caps
              fall outside the tile; short "corner" segments (the usual
              shorthand for this) leave a notch at every join once the stroke
              is this thick. `patternTransform="rotate(45)"` over a vertical
              bar would be shorter still, and react-native-svg tiles that
              into chevrons rather than stripes. */}
          <Pattern id={patternId} width={TILE} height={TILE} patternUnits="userSpaceOnUse">
            <Rect width={TILE} height={TILE} fill={base} />
            <Path
              d={
                `M${-TILE},${TILE} L${TILE},${-TILE} ` +
                `M0,${TILE} L${TILE},0 ` +
                `M0,${2 * TILE} L${2 * TILE},0`
              }
              stroke={stripe}
              // Half the perpendicular period: an even stripe/ground split,
              // the same 9-on-9-off the handoff's CSS gradient draws.
              strokeWidth={hatch.period / 2}
            />
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </Svg>
      {label ? (
        <View style={styles.labelBox} pointerEvents="none">
          <AppText
            variant="cornerTag"
            color={dark ? colors.bonePlaceholder : colors.inkTertiary}
            style={styles.label}
          >
            {label}
          </AppText>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  fill: { width: '100%', height: '100%' },
  labelBox: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  label: { textAlign: 'center', lineHeight: 15 },
});
