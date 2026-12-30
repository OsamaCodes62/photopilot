// mobile/src/sheets/HistorySheet.tsx
//
// Step 23. Rows of 44x56 thumbnail (design/layout.ts's historyThumb) +
// label + meta + action, scrollable to a 340px max height. Row 0 is always
// "Original" / "KEPT FOREVER"; every other row is the prompt text /
// "STEP n · ...". The current row gets an ember ring and reads "Showing";
// every other row offers an ember "Go back".
//
// Replaced src/ui/components/HistoryTimeline.tsx outright (deleted at Step
// 26, once the new EditorScreen.tsx no longer needed it) — different data,
// different shape, different subscription model (that one read
// historyManager.getTimeline() from a module singleton via a manual
// forceUpdate subscription; this one is a plain presentational list over
// caller-supplied rows, the same pattern as every other sheet here).
//
// src/core/historyManager.ts itself is NOT deleted, unlike Step 23's own
// text: src/core/store.ts — quarantined, still compiling for the 17
// feature panels PhotoPilot hasn't touched — imports it directly (push/
// undo/redo/scrubTo). Deleting it would break a quarantined file this
// session was told to leave alone; Step 23's instruction assumed
// historyManager only served the EditorScreen.tsx this repo has since
// replaced, which turned out not to be its only dependent.
import React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { colors } from '../design';
import { historyThumb } from '../design/layout';
import { AppText } from '../design/components/AppText';
import { TextButton } from '../design/components/TextButton';

export interface HistoryRowData {
  id: string;
  thumbUri: string;
  /** "Original" for row 0, the prompt text (verbatim) for every other row. */
  label: string;
  /** "KEPT FOREVER" for row 0, "STEP n · ..." for every other row — the
   *  caller owns the relative-time formatting, this component just
   *  displays whatever string it's given. */
  meta: string;
  isCurrent: boolean;
  /** False for row 0 — the original is kept forever and can't be deleted on
   *  its own (delete the whole project instead). */
  canDelete: boolean;
}

interface HistorySheetProps {
  rows: HistoryRowData[];
  onGoBack: (rowIndex: number) => void;
  /** Keyed by `HistoryRowData.id`, never by row position — a version's id is
   *  stable even where a pruned gap earlier in the chain would throw a
   *  positional index off. Omitted rows render with no Delete action. */
  onDelete?: (versionId: string) => void;
}

const MAX_HEIGHT = 340;

export function HistorySheet({ rows, onGoBack, onDelete }: HistorySheetProps) {
  return (
    <View style={styles.container}>
      <ScrollView style={{ maxHeight: MAX_HEIGHT }} contentContainerStyle={styles.list}>
        {rows.map((row, index) => (
          <View key={row.id} style={styles.row}>
            {/* The ember ring on the current row's thumbnail is state, but
                it's state the row's "Showing" text and the Go back button's
                own name already carry — the picture itself adds nothing a
                screen reader can use. Deliberately NOT `accessible` on the
                row wrapper: that would swallow the Go back button inside a
                grouped element and make it unreachable. */}
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[styles.thumbWrap, row.isCurrent && styles.thumbWrapCurrent]}
            >
              <Image source={{ uri: row.thumbUri }} style={styles.thumb} contentFit="cover" />
            </View>
            <View style={styles.rowText} accessible accessibilityLabel={`${row.label}. ${row.meta}`}>
              <AppText variant="row" color={colors.bone} numberOfLines={1}>
                {row.label}
              </AppText>
              <AppText variant="historyMeta" color={colors.boneSecondary}>
                {row.meta}
              </AppText>
            </View>
            {row.isCurrent ? (
              <AppText
                variant="fine"
                color={colors.boneSecondary}
                accessibilityLabel={`Showing ${row.label} now`}
              >
                Showing
              </AppText>
            ) : (
              <View style={styles.rowActions}>
                <TextButton
                  label="Go back"
                  accessibilityLabel={`Go back to ${row.label}`}
                  accessibilityHint={row.meta}
                  onPress={() => onGoBack(index)}
                  color={colors.ember}
                />
                {row.canDelete && onDelete && (
                  <TextButton
                    label="Delete"
                    accessibilityLabel={`Delete ${row.label}`}
                    accessibilityHint="Removes this step from your edit history. This cannot be undone"
                    onPress={() => onDelete(row.id)}
                    color={colors.danger}
                  />
                )}
              </View>
            )}
          </View>
        ))}
      </ScrollView>
      <View style={styles.footer}>
        <AppText variant="legal" color={colors.boneSecondary}>
          Your original photo is always kept. Tap any step to go back to it.
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 20,
  },
  list: {
    paddingVertical: 8,
    gap: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
  },
  thumbWrap: {
    width: historyThumb.w,
    height: historyThumb.h,
    borderRadius: historyThumb.radius,
    overflow: 'hidden',
  },
  thumbWrapCurrent: {
    borderWidth: 2,
    borderColor: colors.ember,
  },
  thumb: {
    width: '100%',
    height: '100%',
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  footer: {
    paddingVertical: 16,
    borderTopWidth: 1,
    borderTopColor: colors.hairlineDark,
  },
});
