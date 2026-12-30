// mobile/src/sheets/MenuSheet.tsx
//
// Step 24. Three rows the design README never documents but the prototype
// implements: Edit history, Basic adjustments, Start over. Plus an optional
// fourth, first in the list: Save.
//
// Save is here because without it an adjust-only edit has no way out of the
// app. The Result screen owns the ember Save button, but you only ever reach
// Result by GENERATING — so a user who imported a photo, cropped it,
// straightened it and warmed it up, and never asked the AI for anything,
// could not get their own photograph back. That is the flow this row exists
// for, and it is the reason the row is optional rather than universal: the
// Result screen passes no `onSave`, because its Save button is already on
// screen under the photo and a second path to it in a menu is clutter.
//
// First in the list rather than last: it is the only row here that finishes
// something. The destructive row stays at the bottom where destructive rows
// belong, as far from it as the list allows.
//
// A fourth row, "Compare with original", used to live here as a manual
// on/off toggle for the stage's compare view. Stays removed from here: that
// toggle now lives as its own icon in EditorScreen.tsx's header, directly
// above the canvas it affects, rather than a menu tap away — long-press
// still peeks at the original and dragging the divider still compares it
// precisely, matching the design's own Result-screen gestures once that
// icon has been pressed.
//
// "Start over discards every version and every adjustment with one tap and
// no confirmation, in a product whose entire promise is that nothing is
// ever lost" — a real design hole, not a prototype shortcut (this step's
// own words). Fixed at the one place that guarantees it: this component
// shows a native confirm itself, rather than trusting every future caller
// to remember to ask.
import React from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { colors, touch } from '../design';
import { AppText } from '../design/components/AppText';
import { saveActionLabel } from '../persistence/photoLibrary';

function rowColor(destructive?: boolean, disabled?: boolean): string {
  if (disabled) return colors.boneDisabled;
  return destructive ? colors.danger : colors.bone;
}

interface MenuSheetProps {
  requiresAd?: boolean;
  editCount: number; // versions.length - 1
  /** Omit on any screen that already shows a Save control of its own. */
  onSave?: () => void;
  /** Mid-save. The row says so and stops accepting presses — the bake takes
   *  long enough on a full-resolution photo that a row which looked inert
   *  would get pressed again. */
  saving?: boolean;
  onEditHistory: () => void;
  onBasicAdjustments: () => void;
  onStartOver: () => void;
  /** Only generated-result screens supply this. The report is submitted
   * in-app, per Play's AI-generated-content policy. */
  onReportGeneratedContent?: () => void;
}

export function MenuSheet({
  requiresAd = false,
  editCount,
  onSave,
  saving = false,
  onEditHistory,
  onBasicAdjustments,
  onStartOver,
  onReportGeneratedContent,
}: MenuSheetProps) {
  const confirmStartOver = () => {
    Alert.alert(
      'Start over?',
      'This discards every edit and adjustment on this photo. Your original photo is never affected, but this cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Start Over', style: 'destructive', onPress: onStartOver },
      ]
    );
  };

  return (
    <View style={styles.container}>
      {onSave && (
        <MenuRow
          label={saving ? 'Saving…' : requiresAd ? 'Watch an ad to save' : saveActionLabel}
          accessibilityHint="Saves the photo as you see it now, with every adjustment applied"
          disabled={saving}
          onPress={onSave}
        />
      )}
      <MenuRow
        label="Edit history"
        detail={`${editCount} steps`}
        accessibilityHint="Opens the list of every version of this photo"
        onPress={onEditHistory}
      />
      <MenuRow
        label="Basic adjustments"
        accessibilityHint="Opens the brightness, colour and crop controls"
        onPress={onBasicAdjustments}
      />
      {onReportGeneratedContent && (
        <MenuRow
          label="Report this result"
          accessibilityHint="Reports this AI-generated result to PhotoPilot without leaving the app"
          onPress={onReportGeneratedContent}
        />
      )}
      <MenuRow
        label="Start over"
        accessibilityHint="Discards every edit on this photo. Asks you to confirm first"
        onPress={confirmStartOver}
        destructive
      />
    </View>
  );
}

function MenuRow({
  label,
  detail,
  onPress,
  destructive,
  disabled,
  accessibilityHint,
}: {
  label: string;
  detail?: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      // The detail ("3 steps") is a second text node the row's own name has
      // to absorb — read separately it is a stray fragment with no subject.
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      style={styles.row}
      onPress={onPress}
    >
      <AppText variant="row" color={rowColor(destructive, disabled)}>
        {label}
      </AppText>
      {detail && (
        <AppText variant="fine" color={colors.boneSecondary}>
          {detail}
        </AppText>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: touch.listRow,
  },
});
