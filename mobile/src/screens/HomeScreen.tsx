// mobile/src/screens/HomeScreen.tsx
//
// Home is a style gallery. Frames 6a / 6b of
// `Design/design_handoff_home_rn`.
//
// ## What changed, and what did not
//
// RECENT is gone — the header, its "All projects" TextButton, and the
// 3-column `grid.homeRecent` strip, together with the long-press-to-delete
// flow that hung off it (`readIndex` / `removeSummary` /
// `deleteProjectFiles` / `deleteRemoteProject`). The Projects tab already
// owns that list and owns the identical delete flow, so nothing is lost;
// `grid.homeRecent` is left in design/layout.ts as the handoff asks
// ("leave the token, it is harmless, but do not reuse it here").
//
// Kept to the point: the top row, the hero (the hard-broken serif headline —
// see below — the 262pt subtitle, the 58pt CTA), `paddingTop: 56`,
// `paddingHorizontal: 22`, `marginTop: 40` on the hero, `marginTop: 15` on
// the subtitle, the sign-in bonus modal, and ImportSheetHost's behaviour.
// The single metric that moves is the CTA's `marginTop`, 26 -> 24, so the
// first row heading lands on the same baseline grid as the rest.
//
// The headline is still hard-broken with \n exactly where the design's own
// <br> falls ("Transform<br>your photos") — RN wraps greedily with no
// text-wrap:pretty equivalent, and adjustsFontSizeToFit breaks the type
// scale, so the break has to be literal.
//
// ## Structure
//
// One vertical `FlatList`, with each row's own horizontal scroller nested
// inside it — the one nesting RN supports without a virtualisation warning
// (different axis).
//
// The top row (wordmark, credit pill, avatar) is OUTSIDE the list, so it is
// the header in 6a and the compressed header in 6b without either being
// animated. The chip strip is the list's first row, pinned with
// `stickyHeaderIndices` — §1: "Implement with a sticky header on the outer
// ScrollView/FlatList rather than an animated overlay." Index 1, not 0,
// because `ListHeaderComponent` is the scroll view's own child 0.
//
// ONE DEPARTURE from frame 6a: the chips are in flow below the CTA, so they
// are on screen from the first scroll rather than appearing only once the
// hero has fully cleared. 6a's own note is that the second row is "cut by
// the fold so the screen reads as scrollable"; making the chips appear at a
// scroll threshold instead is the animated overlay §1 rules out.
//
// The last card in every horizontal row is intentionally cut by the right
// edge. Do not add right padding to "fix" it — the bleed is what tells the
// user the row scrolls.
//
// ## The sign-in bonus pitch
//
// Unchanged, and still on mount rather than on focus — state/
// signInPitchStore.ts's latch is only meaningful if this effect body runs at
// most once per session; a useFocusEffect would re-evaluate (and, before the
// latch is set, re-show) the pitch on every tab switch back to Home. Three
// things must all hold: nothing has shown it this session; the device is
// anonymous RIGHT NOW (`hydrateAccountState` first, because `useAccountStore`
// starts every session with a null `userId` until something hydrates it, and
// Home is the one screen that never otherwise calls it); and the bonus has
// not already been spent by this device in an earlier session
// (`hasClaimedSignInBonus`, durable and independent of the second — decision
// #6 means signing out never undoes the bonus).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from 'react-native';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation, useScrollToTop } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors, emberA, grid, gutter, radii, touch } from '../design';
import { tabBarBottomEdge, tabBarClippedClearance } from '../design/layout';
import { BrandLogo } from '../design/components/BrandLogo';
import { AppText } from '../design/components/AppText';
import { LoadingLine } from '../design/components/LoadingLine';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { SignInBonusModal } from '../design/components/SignInBonusModal';
import { AccountAvatar } from '../design/components/AccountAvatar';
import { PlusIcon } from '../design/icons/plus';
import { SparkleIcon } from '../design/icons/sparkle';
import { DiamondIcon } from '../design/icons/diamond';
import { ChevronDisclosureIcon } from '../design/icons/chevronDisclosure';
import { useEntitlementStore } from '../state/entitlementStore';
import { useImportSheetStore } from '../state/importSheetStore';
import { useSignInPitchStore } from '../state/signInPitchStore';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { useRewardsStore } from '../state/rewardsStore';
import { hasClaimedSignInBonus, hydrateAccountState, useAccountStore } from '../commerce/signIn';
import type { Category, CategoryLayout } from '../domain/styleCatalog';
import { StyleCard, StyleCardLoading, cardWidthFor } from './home/StyleCard';
import type { RootStackParamList } from '../app/routes';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** The vertical list's rows: one sticky chip strip, then the categories. */
type HomeRow = { kind: 'chips' } | { kind: 'category'; category: Category };

export function HomeScreen() {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const navigation = useNavigation<Nav>();
  const creditsLabel = useEntitlementStore((s) => s.creditsLabel());
  const subscribed = useEntitlementStore((s) => s.subscribed);
  const openImportSheet = useImportSheetStore((s) => s.setOpen);
  const allCategories = useStyleCatalogStore((s) => s.categories);
  const categories = useMemo(() => allCategories.filter((c) => !c.hiddenOnHome), [allCategories]);
  // A chip strip needs something to choose between: with one category it
  // would be "All" and that category's name, both showing the same row.
  const showChips = categories.length > 1;
  const selectedCategoryId = useStyleCatalogStore((s) => s.selectedCategoryId);
  const syncing = useStyleCatalogStore((s) => s.syncing);
  const selectCategory = useStyleCatalogStore((s) => s.selectCategory);
  const rewardsHydrated = useRewardsStore((s) => s.hydrated);
  const claimedToday = useRewardsStore((s) => s.claimedToday);
  const streakDay = useRewardsStore((s) => s.streakDay);
  const adCredits = useRewardsStore((s) => s.grantCredits);
  const hydrateRewards = useRewardsStore((s) => s.hydrate);
  const [showBonusPitch, setShowBonusPitch] = useState(false);
  const [showScrollHint, setShowScrollHint] = useState(true);
  const listRef = useRef<FlatList<HomeRow>>(null);
  useScrollToTop(listRef);

  useFocusEffect(
    useCallback(() => {
      // The catalogue hydrates once, at import (state/styleCatalogStore.ts).
      // On focus, not on mount: the check-in can be claimed from the Earn
      // credits modal, and Home's strip has to be gone when the user comes
      // back from it.
      hydrateRewards();
    }, [hydrateRewards])
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (useSignInPitchStore.getState().shownThisSession) return;
      await hydrateAccountState();
      if (cancelled) return;
      if (useAccountStore.getState().userId !== null) return;
      const alreadyClaimed = await hasClaimedSignInBonus();
      if (cancelled || alreadyClaimed) return;
      // Set the latch the instant the decision is made, not on dismiss —
      // so a remount before the user acts still can't re-arm it.
      useSignInPitchStore.getState().markShown();
      setShowBonusPitch(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // The chip strip is the list's first row so it can be sticky — see the
  // header. Everything after it is a category. Memoised with the handlers
  // below so that a credit or reward change re-renders the header, not
  // every row and card of the gallery.
  const rows = useMemo<HomeRow[]>(() => {
    const selected = showChips ? selectedCategoryId : null;
    const visible = selected ? categories.filter((c) => c.id === selected) : categories;
    const categoryRows = visible.map((category) => ({ kind: 'category' as const, category }));
    return showChips ? [{ kind: 'chips' }, ...categoryRows] : categoryRows;
  }, [categories, selectedCategoryId, showChips]);

  // More templates are still arriving: the first row says so.
  const loadingCategoryId = categories[0]?.id;

  const openStyle = useCallback(
    (styleId: string) => navigation.navigate('StyleDetail', { styleId }),
    [navigation]
  );
  const openCategory = useCallback(
    (categoryId: string) => navigation.navigate('CategoryDetail', { categoryId }),
    [navigation]
  );

  // §4.1 (the pill's dot) and §4.2 (the strip) are the same condition:
  // today's check-in is still unclaimed. "It disappears once claimed — it is
  // not a permanent fixture." Held back until rewards have hydrated so it
  // doesn't flash in and out on a cold start.
  // Free tier only: the server refuses ads for subscribers.
  const rewardUnclaimed = !subscribed && rewardsHydrated && !claimedToday;

  // Logo, diamond, pill and avatar fill a 393pt iPhone almost exactly; on a
  // 360dp Android phone "0 CREDITS LEFT" pushed the avatar off the edge and
  // squeezed the logo into the diamond. Under 390 the pill drops "left" (the
  // accessibility label keeps the full phrase), and the pill may still shrink
  // after that rather than the row overflowing.
  const pillLabel = windowWidth < 390 ? creditsLabel.replace(/ left$/, '') : creditsLabel;

  // §1: "The grid card width is derived, not fixed: (393 - 44 padding - 11
  // gap) / 2 = 169. If the padding changes, so does this number — never
  // hardcode 169." Derived from the window and the tokens, so it is right on
  // every width and follows `gutter.paper` / `grid.projects` if either moves.
  const gridCardWidth =
    (windowWidth - gutter.paper * 2 - grid.projects.colGap * (grid.projects.cols - 1)) /
    grid.projects.cols;

  const renderRow = useCallback(
    ({ item, index }: { item: HomeRow; index: number }) =>
      item.kind === 'chips' ? (
        <ChipStrip categories={categories} selectedId={selectedCategoryId} onSelect={selectCategory} />
      ) : (
        <CategoryRow
          category={item.category}
          first={index === (showChips ? 1 : 0)}
          gridCardWidth={gridCardWidth}
          loading={syncing && item.category.id === loadingCategoryId}
          onOpenStyle={openStyle}
          onSeeAll={openCategory}
        />
      ),
    [categories, gridCardWidth, loadingCategoryId, openCategory, openStyle, selectCategory, selectedCategoryId, showChips, syncing]
  );

  // Only until the hint has done its job: after that, every scroll frame
  // crossing to JS would be for nothing.
  const hideHintOnScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (event.nativeEvent.contentOffset.y > 8) setShowScrollHint(false);
  }, []);

  return (
    // The bottom padding clips the list at the pill's own bottom edge:
    // rows scroll under the glass, and nothing draws in the bare strip
    // below it. See design/layout.ts's tabBarBottomEdge.
    <View style={[styles.container, { paddingBottom: tabBarBottomEdge(insets.bottom) }]}>
      {/* Outside the list: this row is the header in 6a and the compressed
          header in 6b. */}
      <View style={styles.topRow}>
        <BrandLogo variant="lockup" height={22} style={styles.logo} />
        <View style={styles.topRowActions}>
          {!subscribed && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Upgrade to Pro"
              accessibilityHint="Opens PhotoPilot Pro plans and pricing"
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              style={styles.upgradeButton}
              onPress={() => navigation.navigate('Paywall')}
            >
              <DiamondIcon size={16} />
            </Pressable>
          )}
          {/* §4.1: the credit pill opens the paywall — "Earn credits free"
              there is the one tap further in. An ember dot rides on it
              while a reward is unclaimed. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              rewardUnclaimed ? `${creditsLabel}. Reward ready` : `${creditsLabel}. View plans`
            }
            accessibilityHint="Opens plans and ways to earn credits"
            style={styles.creditsPill}
            onPress={() => navigation.navigate('Paywall')}
          >
            <SparkleIcon size={11} />
            <AppText variant="creditPill" color={colors.inkSecondary} numberOfLines={1} style={styles.creditsText}>
              {pillLabel}
            </AppText>
            {rewardUnclaimed ? <View style={styles.unclaimedDot} /> : null}
          </Pressable>
          <AccountAvatar />
        </View>
      </View>

      <FlatList
        ref={listRef}
        testID="home-gallery"
        // Turning stickyHeaderIndices on or off under a mounted list (a
        // first launch starts with the one bundled row, then the catalogue
        // brings the rest and the chip strip) crashes Android's Fabric
        // mounting layer ("addViewAt: failed to insert view"). A new key
        // gives the strip's arrival a fresh list instead.
        key={showChips ? 'with-chips' : 'no-chips'}
        data={rows}
        keyExtractor={rowKey}
        // Child 0 is ListHeaderComponent; the chip row is data index 0, so
        // child 1.
        stickyHeaderIndices={showChips ? [1] : undefined}
        // The chip strip and the first two rows fill the first screen; the
        // rest mount as they scroll near, not all on the first frame.
        initialNumToRender={3}
        windowSize={5}
        showsVerticalScrollIndicator={false}
        onScroll={showScrollHint && showChips ? hideHintOnScroll : undefined}
        scrollEventThrottle={showScrollHint && showChips ? 16 : undefined}
        contentContainerStyle={{ paddingBottom: tabBarClippedClearance() }}
        ListHeaderComponent={
          <View style={styles.listHeader}>
            <View style={styles.hero}>
              <AppText
                variant="display"
                color={colors.ink}
                accessibilityRole="header"
                // Hard-broken with \n to match the design's own <br> (see
                // this file's header) — a screen reader would otherwise
                // pause mid-phrase at the line break.
                accessibilityLabel="Transform your photos"
              >
                {'Transform\nyour photos'}
              </AppText>
              <AppText variant="body" color={colors.inkSecondary} style={styles.subtitle}>
                Edit your photos simply by describing what you want.
              </AppText>
              <PrimaryButton
                label="New photo"
                accessibilityLabel="New photo"
                accessibilityHint="Choose a photo from your library or take one with the camera"
                surface="home"
                icon={<PlusIcon size={19} />}
                onPress={() => openImportSheet(true)}
                style={styles.importCta}
              />
            </View>

            {rewardUnclaimed ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Day ${streakDay} ready. Watch an ad for ${adCredits} credits`}
                accessibilityHint="Opens your daily check-in"
                onPress={() => navigation.navigate('EarnCredits')}
                style={styles.earnStrip}
              >
                <SparkleIcon size={13} />
                <AppText variant="label" color={colors.emberDark} style={styles.earnStripLabel}>
                  {`Day ${streakDay} ready · watch an ad for ${adCredits} credits`}
                </AppText>
                <ChevronDisclosureIcon size={8} color={colors.emberDark} />
              </Pressable>
            ) : null}
          </View>
        }
        renderItem={renderRow}
      />

      {/* With a single row there is nothing further down to explore. */}
      {showScrollHint && showChips ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.scrollHint, { bottom: tabBarBottomEdge(insets.bottom) + 10 }]}
        >
          <AppText variant="fine" color={colors.emberInk}>Scroll to explore</AppText>
          <AppText variant="fine" color={colors.emberInk} style={styles.scrollHintArrow}>⌄</AppText>
        </View>
      ) : null}

      <SignInBonusModal
        visible={showBonusPitch}
        onClose={() => setShowBonusPitch(false)}
        onSignedIn={() => setShowBonusPitch(false)}
      />
    </View>
  );
}

function rowKey(row: HomeRow): string {
  return row.kind === 'chips' ? 'chips' : row.category.id;
}

const ChipStrip = React.memo(function ChipStrip({
  categories,
  selectedId,
  onSelect,
}: {
  categories: Category[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  return (
    <View style={styles.chipStripHolder}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipStrip}>
        <Chip label="All" selected={selectedId === null} onPress={() => onSelect(null)} />
        {categories.map((category) => (
          <Chip
            key={category.id}
            label={category.name}
            selected={selectedId === category.id}
            onPress={() => onSelect(category.id)}
          />
        ))}
      </ScrollView>
    </View>
  );
});

function Chip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      accessibilityHint={`Shows only ${label} styles`}
      onPress={onPress}
      // The chip itself is 32 tall by design; the 44pt rule is met with
      // vertical slop rather than by inflating the pill.
      hitSlop={{ top: 6, bottom: 6, left: 0, right: 0 }}
      style={[styles.chip, selected ? styles.chipSelected : styles.chipUnselected]}
    >
      <AppText variant="chip" color={selected ? colors.bone : colors.inkSecondary}>
        {label}
      </AppText>
    </Pressable>
  );
}

/** Memoised: its props are stable across everything on Home except a
 *  catalogue change, so the gallery no longer re-renders on a credit or
 *  reward update, or on the first scroll. */
const CategoryRow = React.memo(function CategoryRow({
  category,
  first,
  gridCardWidth,
  loading,
  onOpenStyle,
  onSeeAll,
}: {
  category: Category;
  first: boolean;
  gridCardWidth: number;
  /** More of this row is still downloading: end it with a loading card. */
  loading: boolean;
  onOpenStyle: (styleId: string) => void;
  onSeeAll: (categoryId: string) => void;
}) {
  const heading = (
    <View style={[styles.rowHeading, first ? styles.rowHeadingFirst : null]}>
      <AppText variant="importTitle" color={colors.ink} accessibilityRole="header">
        {category.name}
      </AppText>
      {loading ? (
        <LoadingLine
          style={styles.rowLine}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={`Loading more ${category.name} templates`}
          accessibilityLiveRegion="polite"
        />
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`See all ${category.name}`}
        accessibilityHint="Shows every style in this category"
        onPress={() => onSeeAll(category.id)}
        hitSlop={12}
        style={styles.seeAll}
      >
        <AppText variant="link" color={colors.ember}>
          See all
        </AppText>
      </Pressable>
    </View>
  );

  if (category.layout === 'grid') {
    return (
      <View>
        {heading}
        <View style={styles.gridBody}>
          {category.styles.map((style) => (
            <StyleCard
              key={style.id}
              layout="grid"
              width={gridCardWidth}
              style={style}
              onPress={() => onOpenStyle(style.id)}
            />
          ))}
        </View>
      </View>
    );
  }

  return (
    <View>
      {heading}
      <FlatList
        horizontal
        data={category.styles}
        keyExtractor={(style) => style.id}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rowBody}
        ItemSeparatorComponent={RowSeparator}
        // Fixed-width cards: ~3 are on screen, so mount a few and lay out
        // the rest by arithmetic instead of measuring each one.
        initialNumToRender={4}
        windowSize={3}
        getItemLayout={(_, index) => {
          const step = cardWidthFor(category.layout as 'wide' | 'compare' | 'scroller') + ROW_GAP;
          return { length: step, offset: ROW_INSET + step * index, index };
        }}
        renderItem={({ item }) => (
          <StyleCard layout={category.layout} style={item} onPress={() => onOpenStyle(item.id)} />
        )}
        ListFooterComponent={
          loading ? (
            <View style={styles.loadingFooter}>
              <StyleCardLoading layout={category.layout as Exclude<CategoryLayout, 'grid'>} />
            </View>
          ) : null
        }
      />
    </View>
  );
});

/** `rowSeparator`'s width: the gap between the horizontal rows' cards. */
const ROW_GAP = 10;
/** `rowBody`'s leading inset, which the rows' item offsets start after. */
const ROW_INSET = 22;

function RowSeparator() {
  return <View style={styles.rowSeparator} />;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.paper,
    paddingTop: 56,
  },
  scrollHint: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    // Solid ember, not a near-paper tint — the hint sat almost invisibly on
    // top of `colors.paper`, which is nearly the same colour.
    backgroundColor: colors.ember,
  },
  scrollHintArrow: { fontSize: 18, lineHeight: 16 },
  // Opaque: it is a sticky header, so rows scroll UNDER it.
  listHeader: { backgroundColor: colors.paper },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
  },
  logo: {
    flexShrink: 0,
  },
  topRowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
    marginLeft: 12,
  },
  upgradeButton: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.inkBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  creditsPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.inkBorder,
  },
  creditsText: {
    flexShrink: 1,
  },
  /** §4.1: 9pt, a 1.5pt paper ring, at top -3 / right -3. */
  unclaimedDot: {
    position: 'absolute',
    top: -3,
    right: -3,
    width: 9,
    height: 9,
    borderRadius: radii.pill,
    backgroundColor: colors.ember,
    borderWidth: 1.5,
    borderColor: colors.paper,
  },
  hero: {
    paddingHorizontal: 22,
    marginTop: 40,
  },
  subtitle: {
    marginTop: 15,
    maxWidth: 262,
  },
  importCta: {
    // 26 -> 24, so the first row heading lands on the baseline grid.
    marginTop: 24,
  },
  earnStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 18,
    marginHorizontal: 22,
    minHeight: touch.min,
    height: 52,
    borderRadius: radii.project,
    backgroundColor: colors.emberPlan,
    borderWidth: 1,
    borderColor: emberA(0.55),
    paddingHorizontal: 14,
  },
  earnStripLabel: { flex: 1, fontWeight: '500' },
  // The sticky row's own opaque backing, so category rows scroll UNDER it.
  chipStripHolder: {
    backgroundColor: colors.paper,
    borderBottomWidth: 1,
    borderBottomColor: colors.inkHairline,
  },
  chipStrip: {
    flexDirection: 'row',
    gap: 8,
    paddingLeft: gutter.paper,
    paddingRight: gutter.paper,
    paddingTop: 18,
    paddingBottom: 10,
  },
  chip: {
    height: 32,
    paddingHorizontal: 15,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipSelected: { backgroundColor: colors.ink },
  chipUnselected: { borderWidth: 1, borderColor: colors.inkBorder },
  rowHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    marginTop: 26,
  },
  rowHeadingFirst: { marginTop: 30 },
  seeAll: { minHeight: touch.min, justifyContent: 'center' },
  // paddingLeft only — the last card is meant to bleed off the right edge.
  rowBody: { paddingLeft: ROW_INSET, paddingTop: 12 },
  loadingFooter: { marginLeft: ROW_GAP, paddingRight: 22 },
  // Sits in the heading's own top margin, just above the title.
  rowLine: { position: 'absolute', top: -14, left: 22, right: 22 },
  rowSeparator: { width: ROW_GAP },
  gridBody: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: gutter.paper,
    paddingTop: 12,
    columnGap: grid.projects.colGap,
    rowGap: grid.projects.rowGap,
  },
});
