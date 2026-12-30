// mobile/src/features/template-editor/PhotoDropZone.tsx
//
// 1k/1l of Design/design_handoff_template_upload_flow: what the editor
// canvas shows once the user has removed their own photo. There is nothing
// to select or adjust, so the stage's corner chips go with the photo; the
// idea chips stay (`children`), since picking a different sentence is still
// a sensible thing to do. Tapping anywhere opens the picker for Photo 1 —
// or the two-step one, when the reference is gone too.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { colors, radii, white } from '../../design';
import { AppText } from '../../design/components/AppText';
import { PlusIcon } from '../../design/icons/plus';

interface PhotoDropZoneProps {
  subtitle: string;
  onPress: () => void;
  children?: React.ReactNode;
}

export function PhotoDropZone({ subtitle, onPress, children }: PhotoDropZoneProps) {
  return (
    <View style={styles.frame}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Add your photo"
        accessibilityHint={subtitle}
        onPress={onPress}
        style={({ pressed }) => [styles.zone, pressed && styles.pressed]}
      >
        <View style={styles.plusCircle}>
          <PlusIcon size={24} strokeWidth={1.8} color={colors.bone} />
        </View>
        <View style={styles.copy}>
          <AppText variant="optionTitle" color={colors.bone}>
            Add your photo
          </AppText>
          <AppText variant="link" color={colors.boneSecondary} style={styles.sub}>
            {subtitle}
          </AppText>
        </View>
      </Pressable>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, marginHorizontal: 10, marginBottom: 6 },
  zone: {
    flex: 1,
    borderRadius: radii.button,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.dashedDark,
    backgroundColor: white(0.03),
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  plusCircle: {
    width: 60,
    height: 60,
    borderRadius: radii.pill,
    backgroundColor: colors.fillDark08,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  copy: { alignItems: 'center', gap: 4 },
  sub: { textAlign: 'center', lineHeight: 18.9 },
  pressed: { opacity: 0.8 },
});
