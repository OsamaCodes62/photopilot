// mobile/src/screens/ProjectsScreen.tsx
//
// The real Projects tab, built to the handoff prototype's own Projects
// screen (design_handoff_photopilot/design/PhotoPilot.dc.html): a two-up
// grid of 3:4 cards, each with a version badge, a title and a mono meta
// line, over the paper ground — plus the prototype's empty state, which is
// a striped placeholder card and a single "Create your first edit" CTA
// rather than a sentence apologising for being empty.
//
// It reads the same `projectIndex` Home does, and reuses Home's delete flow
// verbatim (long-press -> confirm -> remote delete -> local files -> index),
// because a project deleted from one surface must disappear from both.
import React, { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { colors, grid, gutter, radii } from '../design';
import { tabBarClearance } from '../design/layout';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { PlusIcon } from '../design/icons/plus';
import { KebabIcon } from '../design/icons/kebab';
import { useImportSheetStore } from '../state/importSheetStore';
import { readIndex } from '../persistence/projectIndex';
import { resolveProjectPath } from '../persistence/projectFiles';
import type { ProjectSummary } from '../domain/types';
import type { RootStackParamList } from '../app/routes';

type Nav = NativeStackNavigationProp<RootStackParamList>;

/** "3 VERSIONS · TODAY" — the prototype's own meta formula. `editCount`
 *  already excludes the original, which is why a project with one edit reads
 *  "1 VERSION" and not "2". */
function metaLine(item: ProjectSummary): string {
  const count =
    item.editCount === 0
      ? 'ORIGINAL ONLY'
      : `${item.editCount} ${item.editCount === 1 ? 'VERSION' : 'VERSIONS'}`;
  const updated = new Date(item.updatedAt);
  const now = new Date();
  const sameDay =
    updated.getFullYear() === now.getFullYear() &&
    updated.getMonth() === now.getMonth() &&
    updated.getDate() === now.getDate();
  if (sameDay) return `${count} · TODAY`;
  const days = Math.floor((now.getTime() - updated.getTime()) / 86_400_000);
  if (days < 7) return `${count} · ${days}D AGO`;
  return `${count} · ${updated.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase()}`;
}

export function ProjectsScreen() {
  const navigation = useNavigation<Nav>();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();

  // Derived, not `flex: 1`. In a two-column FlatList the final row of an ODD
  // count holds a single child, and a `flex: 1` child there stretches to the
  // whole row — one project rendered double-width under a tidy pair. Same
  // column math HomeScreen and CategoryDetailScreen use, against the
  // `grid.projects` metrics this screen is the namesake of.
  const cardWidth =
    (windowWidth - gutter.paper * 2 - grid.projects.colGap * (grid.projects.cols - 1)) /
    grid.projects.cols;
  const openImportSheet = useImportSheetStore((s) => s.setOpen);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);

  // Re-read on focus rather than once on mount: an edit made in the editor
  // changes this list, and the tab is still mounted behind it.
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      readIndex()
        .then((index) => {
          // Same list as last time (the usual case on a tab return) keeps
          // the same array, so the grid does not re-render every card.
          if (!cancelled) setProjects((prev) => (sameProjects(prev, index.projects) ? prev : index.projects));
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, []),
  );

  // Rename and delete live in the options sheet
  // (screens/ProjectOptionsSheet.tsx); the grid re-reads the index when the
  // sheet closes and this screen is focused again.
  const openOptions = useCallback(
    (item: ProjectSummary) =>
      navigation.navigate('ProjectOptions', {
        projectId: item.id,
        title: item.title,
        coverCardPath: item.coverCardPath,
      }),
    [navigation]
  );

  const openProject = useCallback(
    (projectId: string) => navigation.navigate('Editor', { projectId }),
    [navigation]
  );
  const renderCard = useCallback(
    ({ item }: { item: ProjectSummary }) => (
      <ProjectCard item={item} width={cardWidth} onOpen={openProject} onOptions={openOptions} />
    ),
    [cardWidth, openOptions, openProject]
  );

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <AppText variant="screenTitle" color={colors.ink} accessibilityRole="header">
          Projects
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New photo"
          accessibilityHint="Choose a photo from your library or take one with the camera"
          style={styles.addButton}
          onPress={() => openImportSheet(true)}
        >
          <PlusIcon size={17} strokeWidth={1.8} color={colors.ink} />
        </Pressable>
      </View>

      {projects.length === 0 ? (
        <View style={styles.empty}>
          {/* The prototype's striped placeholder card — a shape where a
              project will be, rather than an icon about emptiness. */}
          <View style={styles.emptyCard} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {STRIPES.map((top) => (
              <View key={top} style={[styles.emptyStripe, { top }]} />
            ))}
          </View>
          <AppText variant="emptyTitle" color={colors.ink} accessibilityRole="header">
            Your edits will appear here.
          </AppText>
          <AppText variant="body" color={colors.inkSecondary} style={styles.emptyBody}>
            Every project keeps its own history, so you can always go back to the original.
          </AppText>
          <PrimaryButton
            label="Create your first edit"
            accessibilityHint="Choose a photo from your library or take one with the camera"
            onPress={() => openImportSheet(true)}
          />
        </View>
      ) : (
        <FlatList
          data={projects}
          keyExtractor={(item) => item.id}
          numColumns={2}
          columnWrapperStyle={styles.row}
          contentContainerStyle={[
            styles.grid,
            { paddingBottom: tabBarClearance(insets.bottom) },
          ]}
          renderItem={renderCard}
          // Three rows fill the first screen; the rest mount as they near.
          initialNumToRender={6}
        />
      )}
    </SafeAreaView>
  );
}

/** Whether two index reads describe the same grid, card for card. */
function sameProjects(a: ProjectSummary[], b: ProjectSummary[]): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => {
      const q = b[i];
      return (
        p.id === q.id &&
        p.title === q.title &&
        p.editCount === q.editCount &&
        p.coverCardPath === q.coverCardPath &&
        p.updatedAt === q.updatedAt
      );
    })
  );
}

/** One project card. Memoised, and its meta line formatted once per render
 *  rather than twice, so a delete or a focus re-read only redraws the cards
 *  that changed. */
const ProjectCard = React.memo(function ProjectCard({
  item,
  width,
  onOpen,
  onOptions,
}: {
  item: ProjectSummary;
  width: number;
  onOpen: (projectId: string) => void;
  onOptions: (item: ProjectSummary) => void;
}) {
  const meta = metaLine(item);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.title}, ${meta.toLowerCase()}`}
      accessibilityHint="Opens this project in the editor. Long-press for options"
      accessibilityActions={[{ name: 'options', label: 'Rename or delete' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'options') onOptions(item);
      }}
      style={[styles.card, { width }]}
      onPress={() => onOpen(item.id)}
      onLongPress={() => onOptions(item)}
    >
      <View style={styles.thumbFrame}>
        <Image
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          source={{ uri: resolveProjectPath(item.id, item.coverCardPath) }}
          style={styles.thumb}
          contentFit="cover"
          recyclingKey={item.id}
        />
        {/* The visible way in to rename or delete: long-press was
            the only one, and nothing on the card said so. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Options for ${item.title}`}
          accessibilityHint="Rename or delete this project"
          hitSlop={8}
          onPress={() => onOptions(item)}
          style={({ pressed }) => [styles.more, pressed && styles.morePressed]}
        >
          <KebabIcon size={14} color={colors.bone} />
        </Pressable>
        {item.editCount > 0 && (
          <View style={styles.badge}>
            <AppText variant="projBadge" color={colors.bone}>
              {`V${item.editCount}`}
            </AppText>
          </View>
        )}
      </View>
      <AppText variant="projTitle" color={colors.ink} numberOfLines={1}>
        {item.title}
      </AppText>
      <AppText variant="projectMeta" color={colors.inkTertiary}>
        {meta}
      </AppText>
    </Pressable>
  );
});

/** Diagonal stripe offsets for the empty-state card. The prototype draws
 *  this with a repeating-linear-gradient, which RN has no equivalent for —
 *  discrete rotated bars are the closest honest translation. */
const STRIPES = [-14, 0, 14, 28, 42, 56, 70, 84, 98, 112, 126];

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.paper,
    paddingTop: 24,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingBottom: 10,
  },
  addButton: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.inkBorder,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grid: {
    paddingHorizontal: gutter.paper,
    paddingTop: 12,
  },
  row: {
    gap: grid.projects.colGap,
    marginBottom: grid.projects.rowGap,
    // Explicit so a last row holding one card keeps it in the left column
    // rather than centring or spreading it.
    justifyContent: 'flex-start',
  },
  card: {
    // Width comes from the call site (see cardWidth) — a fixed half-row is
    // what keeps the grid two columns wide at any project count.
    gap: 9,
  },
  thumbFrame: {
    aspectRatio: 3 / 4,
    borderRadius: radii.thumb + 3,
    overflow: 'hidden',
    backgroundColor: colors.tileLight,
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  more: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 30,
    height: 30,
    borderRadius: radii.pill,
    backgroundColor: colors.projectBadge,
    alignItems: 'center',
    justifyContent: 'center',
  },
  morePressed: { opacity: 0.6 },
  // Top-left: the options button owns the top-right corner.
  badge: {
    position: 'absolute',
    top: 8,
    left: 8,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: radii.xs,
    backgroundColor: colors.projectBadge,
  },
  empty: {
    paddingHorizontal: 34,
    paddingTop: 70,
    alignItems: 'center',
  },
  emptyCard: {
    width: 100,
    height: 128,
    marginBottom: 26,
    borderRadius: radii.thumb + 3,
    borderWidth: 1,
    borderColor: colors.inkBorder15,
    overflow: 'hidden',
  },
  emptyStripe: {
    position: 'absolute',
    left: -40,
    right: -40,
    height: 7,
    backgroundColor: colors.inkStripe,
    transform: [{ rotate: '-45deg' }],
  },
  emptyBody: {
    textAlign: 'center',
    marginTop: 11,
    marginBottom: 24,
  },
});
