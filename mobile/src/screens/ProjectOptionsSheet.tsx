// mobile/src/screens/ProjectOptionsSheet.tsx
//
// A project card's "⋯" (and its long-press): what you can do with a whole
// project without opening it. Nothing here costs credits or asks for an ad —
// saving a photo can, so it stays in the editor and on Result, where the
// person sees what they are saving. The Profile sheets' action-sheet shape
// (design/profile/SheetModal.tsx), on the Projects screen's paper:
//
//   * Rename — every import starts "Untitled", so this is the one that
//     makes the grid readable.
//   * Delete project — last, in red, and behind the system confirmation, so
//     the destructive row is never the first thing under the thumb.
import React, { useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { IconProps } from '../design/icons/Icon';
import { TrashIcon } from '../design/icons/profile';
import { PencilIcon } from '../design/icons/pencil';
import { Grabber, SheetModal } from '../design/profile/SheetModal';
import { P, PT } from '../design/profile/tokens';
import { deleteProject } from '../app/projectActions';
import { resolveProjectPath } from '../persistence/projectFiles';
import { useToastStore } from '../state/toastStore';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'ProjectOptions'>;

export function ProjectOptionsSheet({ route, navigation }: Props) {
  const { projectId, title, coverCardPath } = route.params;
  const [busy, setBusy] = useState(false);

  const confirmDelete = (close: (then?: () => void) => void) =>
    Alert.alert(
      'Delete this project?',
      'This deletes the photo, every edit made to it, and its history. This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            try {
              await deleteProject(projectId);
              close(() => useToastStore.getState().show('Project deleted'));
            } catch {
              setBusy(false);
              Alert.alert(
                'Could not delete',
                'This project could not be deleted from your account right now. Please try again.'
              );
            }
          },
        },
      ]
    );

  return (
    <SheetModal kind="action" accessibilityLabel={`Options for ${title}`} locked={busy}>
      {({ close }) => (
        <>
          <Grabber />
          <View style={styles.header}>
            <View style={styles.thumb}>
              <Image
                source={{ uri: resolveProjectPath(projectId, coverCardPath) }}
                style={StyleSheet.absoluteFill}
                contentFit="cover"
                accessibilityIgnoresInvertColors
              />
            </View>
            <Text maxFontSizeMultiplier={1.2} numberOfLines={1} accessibilityRole="header" style={[PT.sheetTitle, styles.ink]}>
              {title}
            </Text>
          </View>

          <Option
            label="Rename"
            icon={PencilIcon}
            onPress={() => close(() => navigation.navigate('RenameProject', { projectId, title }))}
          />
          <Option label="Delete project" icon={TrashIcon} danger onPress={() => confirmDelete(close)} />
        </>
      )}
    </SheetModal>
  );
}

function Option({
  label,
  icon: Icon,
  onPress,
  danger = false,
}: {
  label: string;
  icon: React.ComponentType<IconProps>;
  onPress: () => void;
  danger?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.option, pressed && styles.pressed]}
    >
      <View style={[styles.tile, { backgroundColor: danger ? 'rgba(184,65,47,0.08)' : 'rgba(26,24,21,0.06)' }]}>
        <Icon size={19} color={danger ? P.danger : P.ink} />
      </View>
      <Text maxFontSizeMultiplier={1.2} style={[PT.optionTitle, { color: danger ? P.danger : P.ink }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  ink: { color: P.ink, maxWidth: 280 },
  header: { alignItems: 'center', gap: 8, paddingTop: 8, paddingBottom: 14, paddingHorizontal: 20 },
  thumb: { width: 48, height: 64, borderRadius: 10, overflow: 'hidden', backgroundColor: '#E4DFD7' },
  option: {
    minHeight: 56,
    marginHorizontal: 10,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 12,
  },
  tile: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: 'rgba(26,24,21,0.04)' },
});
