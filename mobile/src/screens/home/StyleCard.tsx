// mobile/src/screens/home/StyleCard.tsx
//
// One tappable style in Home's gallery, in each of the four shapes
// `Design/design_handoff_home_rn` §1 lays out. Split out of HomeScreen.tsx
// because the four differ in more than a number: two are before/after
// splits, one captions over the image and three under it.
//
// | layout     | card            | caption | image        |
// |------------|-----------------|---------|--------------|
// | `wide`     | 206 x 154, r14  | overlay | before/after |
// | `compare`  | 143 x 190, r12  | below   | before/after |
// | `scroller` | 118 x 157 (3:4) | below   | after only   |
// | `grid`     | derived x 276   | below   | after only   |
//
// `grid` is the only shape whose size comes from the caller, so it is also
// the only one that accepts a `height` override — CategoryDetailScreen uses
// that to render the same card square for its three-up tile wall.
//
// Every image slot is a placeholder — no masters have been delivered. See
// design/components/PlaceholderImage.tsx and domain/styleCatalog.ts.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { colors, radii } from '../../design';
import { AppText } from '../../design/components/AppText';
import { PlaceholderImage } from '../../design/components/PlaceholderImage';
import { Skeleton } from '../../design/components/Skeleton';
import type { CategoryLayout, Style } from '../../domain/styleCatalog';
import { captionBelowCard, isComparisonLayout } from '../../domain/styleCatalog';

interface StyleCardProps {
  style: Style;
  layout: CategoryLayout;
  /** Required for `grid`, where the width is derived from the screen, and
   *  ignored everywhere else — the scrolling rows are fixed-width by design
   *  so the last card bleeds off the right edge. */
  width?: number;
  /** Overrides the layout's own card height. Only `grid` has a caller that
   *  needs it (square tiles); every other shape is fixed by the handoff. */
  height?: number;
  /** How many lines the below-card caption may use. One everywhere by
   *  default, which is what keeps the scrolling rows' cards the same height.
   *  CategoryDetail's three-up tiles pass 2: at a third of the screen a name
   *  like "Remove the crowd" ellipsizes, and on a wall of placeholder
   *  images the name is the only thing telling the tiles apart. */
  captionLines?: number;
  onPress: () => void;
}

const CARD = {
  wide: { width: 206, height: 154, radius: 14 },
  compare: { width: 143, height: 190, radius: radii.card },
  scroller: { width: 118, height: 157, radius: radii.card },
  grid: { width: 0, height: 276, radius: radii.card },
} as const;

/** The fixed card widths of the horizontal rows, for their `getItemLayout`. */
export function cardWidthFor(layout: 'wide' | 'compare' | 'scroller'): number {
  return CARD[layout].width;
}

/** A card-shaped placeholder at the end of a row while more templates are still
 *  on their way (the catalogue and its pictures download after launch), so the
 *  shelf says it is loading instead of silently growing. */
export function StyleCardLoading({ layout }: { layout: Exclude<CategoryLayout, 'grid'> }) {
  const card = CARD[layout];
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel="Loading more templates"
      accessibilityLiveRegion="polite"
    >
      <View style={[styles.loadingCard, { width: card.width, height: card.height, borderRadius: card.radius }]}>
        <Skeleton />
      </View>
      <View style={styles.caption}>
        <View style={styles.loadingCaption} />
      </View>
    </View>
  );
}

export function StyleCard({ style, layout, width, height, captionLines = 1, onPress }: StyleCardProps) {
  const card = CARD[layout];
  const cardWidth = layout === 'grid' ? width : card.width;
  const cardHeight = height ?? card.height;
  const captionBelow = captionBelowCard(layout);
  // A before/after pair only when there is a "before" picture: a catalogue
  // template has one picture, which fills the card instead of leaving an empty half.
  const comparison = isComparisonLayout(layout) && style.beforeUri !== null;

  // "Every card is a button with a real label: 'Golden hour, Pro style, 20
  // credits. Opens style details.'"
  const label = `${style.name}, ${style.pro ? 'Pro style, ' : ''}${style.creditCost} credits`;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint="Opens style details"
      onPress={onPress}
      style={[styles.card, { width: cardWidth }]}
    >
      <View style={[styles.frame, { height: cardHeight, borderRadius: card.radius }]}>
        {comparison ? (
          <View style={styles.split}>
            <PlaceholderImage uri={style.beforeUri} tone="before" style={styles.half} />
            <View style={styles.divider} />
            <PlaceholderImage uri={style.afterUri} tone="after" style={styles.half} />
          </View>
        ) : (
          // The `after` master doubles as the plain card image — a style
          // with no before/after comparison needs only masters 2 and 3.
          <PlaceholderImage uri={style.afterUri} tone="before" />
        )}

        {style.pro ? (
          <View style={styles.proPill}>
            <AppText variant="projBadge" color={colors.bone}>
              PRO
            </AppText>
          </View>
        ) : null}

        {captionBelow ? null : (
          <LinearGradient
            colors={['rgba(16,15,14,0)', 'rgba(16,15,14,0.68)']}
            style={styles.captionOverlay}
          >
            <AppText variant="projTitle" color={colors.bone} numberOfLines={1}>
              {style.name}
            </AppText>
          </LinearGradient>
        )}
      </View>

      {captionBelow ? (
        <AppText variant="projTitle" color={colors.ink} numberOfLines={captionLines} style={styles.caption}>
          {style.name}
        </AppText>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  frame: { overflow: 'hidden', backgroundColor: colors.tileLight },
  split: { flex: 1, flexDirection: 'row' },
  half: { flex: 1, width: undefined, height: '100%' },
  /** 1.5pt, white — the seam that says "two images, same subject". */
  divider: { width: 1.5, backgroundColor: '#FFFFFF' },
  proPill: {
    position: 'absolute',
    top: 8,
    right: 8,
    height: 22,
    paddingHorizontal: 8,
    borderRadius: radii.pill,
    backgroundColor: colors.projectBadge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  captionOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    // 26pt of gradient above the text, per §1.
    paddingTop: 26,
    paddingHorizontal: 12,
    paddingBottom: 11,
  },
  caption: { paddingRight: 4, paddingTop: 6 },
  loadingCard: { overflow: 'hidden' },
  loadingCaption: { width: '60%', height: 10, borderRadius: 5, backgroundColor: colors.tileLight },
});
