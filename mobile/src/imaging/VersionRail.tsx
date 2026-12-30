// mobile/src/imaging/VersionRail.tsx
//
// Step 28. The horizontal strip along the bottom of Result's stage: one
// 44x58 tile per LIVE version (domain/selectors.ts's liveVersions filter),
// plus a trailing dashed "All" tile that opens the full HistorySheet.
//
// Same post-filter-index subtlety as EditorScreen.tsx's own historyRows
// useMemo (copied here, not re-derived): pruned versions are always
// contiguous at the END of project.versions, after the active index, so
// filtering them out never changes the index of any version at or before
// activeVersionIndex. That means the post-filter index `i` used below to
// decide "is this the selected tile" (i === project.activeVersionIndex) is
// the exact same number the RAW array would have given it, and is safe to
// hand straight to onSelectVersion -> projectStore's goToVersion(rawIndex)
// with no remapping back to a raw index.
//
// Self-positioning rather than taking a `style` prop: this component bakes
// in its own `position: absolute, bottom: stage.padV` so ResultScreen.tsx
// only has to mount it as a plain sibling of the centered photo box, the
// same way PhotoStage.tsx's own versionChip/maskChip are self-positioned
// overlays rather than something their parent lays out.
import React from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { colors, white } from '../design';
import { ring } from '../design/elevation';
import { stage, versionRail } from '../design/layout';
import { AppText } from '../design/components/AppText';
import { versionTag } from '../domain/selectors';
import type { Project } from '../domain/types';
import { resolveProjectPath } from '../persistence/projectFiles';

interface VersionRailProps {
  project: Project;
  onSelectVersion: (rawIndex: number) => void;
  onOpenHistory: () => void;
}

export function VersionRail({ project, onSelectVersion, onOpenHistory }: VersionRailProps) {
  // Same filter+map shape as EditorScreen.tsx's historyRows — `i` here is
  // the post-filter index, see this file's own header note on why that's
  // safe to both compare against activeVersionIndex and pass to goToVersion.
  const liveVersions = project.versions.filter((v) => v.prunedAt === null);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.rail}
      contentContainerStyle={styles.content}
    >
      {liveVersions.map((version, i) => {
        const selected = i === project.activeVersionIndex;
        // The visible tag is "ORG"/"V1"/"V2" — an abbreviation on a
        // thumbnail, unreadable as a name. Row 0 is always the untouched
        // import; every other tile is one generated edit, named by the
        // prompt that made it.
        const name = i === 0 ? 'Original photo' : `Version ${i}, ${version.label}`;
        return (
          <Pressable
            key={version.id}
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityHint={selected ? undefined : 'Shows this version on the stage'}
            // The only cue for "this is the one you're looking at" is a 2px
            // ember ring around the thumbnail.
            accessibilityState={{ selected }}
            style={[styles.tile, selected ? ring.versionSelected : ring.versionUnselected]}
            onPress={() => onSelectVersion(i)}
          >
            <Image
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              source={{ uri: resolveProjectPath(project.id, version.thumbPath) }}
              style={styles.thumb}
              contentFit="cover"
            />
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={styles.tag}
            >
              <AppText variant="railTag" color={colors.bone}>
                {versionTag(project, i)}
              </AppText>
            </View>
          </Pressable>
        );
      })}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="All versions"
        accessibilityHint="Opens the full edit history for this photo"
        style={styles.allTile}
        onPress={onOpenHistory}
      >
        <AppText variant="railTag" color={colors.boneSecondary}>
          All
        </AppText>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  rail: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: stage.padV,
  },
  content: {
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 8,
  },
  tile: {
    width: versionRail.w,
    height: versionRail.h,
    borderRadius: versionRail.radius,
    overflow: 'hidden',
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  tag: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    paddingVertical: 2,
    backgroundColor: colors.railTag,
  },
  allTile: {
    width: versionRail.w,
    height: versionRail.h,
    borderRadius: versionRail.radius,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: white(0.2),
    alignItems: 'center',
    justifyContent: 'center',
  },
});
