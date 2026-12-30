// mobile/src/screens/CategoryDetailScreen.tsx
//
// "See all" on one of Home's category rows. Pushed, not modal — the same
// "browse context, back should feel like back" reasoning as
// StyleDetailScreen — and, unlike that screen, over the light `colors.paper`
// ground: this is a listing of `StyleCard`s in their `grid` shape, the same
// light-caption treatment ProjectsScreen already uses, not a hero detail
// card.
//
// The wall is `grid.styleTiles`: three-up and SQUARE, which is a browsing
// shape rather than `grid.projects`' 2-up column of tall 3:4 reading cards.
//
// It opens on the category that was tapped, and when that category ends the
// next one (in Home's order) starts right under it, and so on round to the
// ones before it — one scroll, every category, none left unreachable. The
// list is flattened into heading rows and rows of three tiles, so a category
// with hundreds of templates is still virtualised.
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import type { ViewToken } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import type { NativeStackNavigationProp, NativeStackScreenProps } from '@react-navigation/native-stack';
import { colors, gutter, grid } from '../design';
import { AppText } from '../design/components/AppText';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import type { Category, Style } from '../domain/styleCatalog';
import { StyleCard } from './home/StyleCard';
import type { RootStackParamList } from '../app/routes';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type Props = NativeStackScreenProps<RootStackParamList, 'CategoryDetail'>;

type WallRow =
  | { kind: 'heading'; key: string; category: Category }
  | { kind: 'tiles'; key: string; categoryId: string; styles: Style[] };

/** The tapped category first, then the ones after it on Home, then the ones
 *  before it. A category Home hides is only listed when it was the one tapped. */
export function categoryOrder(categories: Category[], startId: string): Category[] {
  const listed = categories.filter((c) => !c.hiddenOnHome || c.id === startId);
  const at = listed.findIndex((c) => c.id === startId);
  return at < 0 ? [] : [...listed.slice(at), ...listed.slice(0, at)];
}

export function wallRows(ordered: Category[], perRow: number): WallRow[] {
  const rows: WallRow[] = [];
  for (const category of ordered) {
    rows.push({ kind: 'heading', key: `h:${category.id}`, category });
    for (let i = 0; i < category.styles.length; i += perRow) {
      rows.push({
        kind: 'tiles',
        key: `t:${category.id}:${i}`,
        categoryId: category.id,
        styles: category.styles.slice(i, i + perRow),
      });
    }
  }
  return rows;
}

export function CategoryDetailScreen() {
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<Props['route']>();
  const { width: windowWidth } = useWindowDimensions();
  const categories = useStyleCatalogStore((s) => s.categories);
  const ordered = useMemo(() => categoryOrder(categories, params.categoryId), [categories, params.categoryId]);
  const rows = useMemo(() => wallRows(ordered, grid.styleTiles.cols), [ordered]);
  const [currentId, setCurrentId] = useState(params.categoryId);
  const current = ordered.find((c) => c.id === currentId) ?? ordered[0];

  // Same derivation every grid in the app uses, against styleTiles' own
  // column count. `aspect: 1` is what makes the card square rather than the
  // 276pt-tall default `grid` shape StyleCard would otherwise draw.
  const cardWidth =
    (windowWidth - gutter.paper * 2 - grid.styleTiles.colGap * (grid.styleTiles.cols - 1)) /
    grid.styleTiles.cols;
  const cardHeight = cardWidth * grid.styleTiles.aspect;

  // The title follows the category at the top of the screen.
  const onViewable = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const first = viewableItems.find((v) => v.isViewable)?.item as WallRow | undefined;
    if (first) setCurrentId(first.kind === 'heading' ? first.category.id : first.categoryId);
  }).current;

  const renderRow = useCallback(
    ({ item }: { item: WallRow }) =>
      item.kind === 'heading' ? (
        <AppText variant="importTitle" color={colors.ink} accessibilityRole="header" style={styles.sectionHeading}>
          {item.category.name}
        </AppText>
      ) : (
        <View style={styles.row}>
          {item.styles.map((style) => (
            <StyleCard
              key={style.id}
              layout="grid"
              width={cardWidth}
              height={cardHeight}
              captionLines={2}
              style={style}
              onPress={() => navigation.navigate('StyleDetail', { styleId: style.id })}
            />
          ))}
        </View>
      ),
    [cardHeight, cardWidth, navigation]
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          accessibilityHint="Returns to Home"
          hitSlop={10}
          style={styles.back}
          onPress={() => navigation.goBack()}
        >
          <ChevronBackIcon size={17} color={colors.ink} />
        </Pressable>
        <AppText variant="screenTitle" color={colors.ink} accessibilityRole="header" style={styles.title}>
          {current?.name ?? 'Styles'}
        </AppText>
      </View>

      {rows.length > 0 ? (
        <FlatList
          data={rows}
          keyExtractor={(row) => row.key}
          contentContainerStyle={styles.grid}
          showsVerticalScrollIndicator={false}
          onViewableItemsChanged={onViewable}
          viewabilityConfig={VIEWABILITY}
          renderItem={renderRow}
        />
      ) : (
        // A category id that's no longer in the catalogue — a remote config
        // that dropped it while this screen was on the back stack.
        <View style={styles.missing}>
          <AppText variant="secondary" color={colors.inkSecondary}>
            This category is no longer available.
          </AppText>
        </View>
      )}
    </SafeAreaView>
  );
}

const VIEWABILITY = { itemVisiblePercentThreshold: 60 };

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.paper, paddingTop: 24 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 22,
    paddingBottom: 14,
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.inkBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { flexShrink: 1 },
  grid: { paddingHorizontal: 22, paddingBottom: 24 },
  sectionHeading: { marginTop: 8, marginBottom: 14 },
  row: { flexDirection: 'row', gap: grid.styleTiles.colGap, marginBottom: grid.styleTiles.rowGap, alignItems: 'flex-start' },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 },
});
