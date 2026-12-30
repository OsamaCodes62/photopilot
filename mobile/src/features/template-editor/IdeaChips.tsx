// mobile/src/features/template-editor/IdeaChips.tsx
//
// The guided editor's idea chips (Design/design_handoff_template_upload_flow
// 1e/1f): a horizontally scrolling row of glass pills sitting 14pt above the
// photo's bottom edge. The first chip is the template itself, marked with a
// sparkle; the rest are the template's alternates. Tapping one swaps the
// prompt sentence (domain/templateEditor.ts's `selectIdea`).
//
// Glass, like the stage's own corner chips, because it sits ON the
// photograph — the fill alone is 32% dark, so the blur is what keeps a
// label legible over a bright sky. The handoff's right-edge fade mask has no
// equivalent without a masked-view native module; the last chip running off
// the edge says "there is more" on its own.
import React from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View, ViewStyle } from 'react-native';
import { BlurView } from 'expo-blur';
import { colors, radii } from '../../design';
import { AppText } from '../../design/components/AppText';
import { SparkleIcon } from '../../design/icons/sparkle';
import type { TemplateIdea } from '../../domain/templates';

interface IdeaChipsProps {
  ideas: TemplateIdea[];
  selectedIndex: number;
  onSelect: (index: number) => void;
}

export function IdeaChips({ ideas, selectedIndex, onSelect }: IdeaChipsProps) {
  if (ideas.length < 2) return null;
  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.row}
        accessibilityRole="tablist"
      >
        {ideas.map((idea, index) => {
          const selected = index === selectedIndex;
          return (
            <Pressable
              key={idea.label}
              accessibilityRole="tab"
              accessibilityLabel={idea.isTemplate ? `${idea.label}, the template's own prompt` : idea.label}
              accessibilityState={{ selected }}
              onPress={() => onSelect(index)}
              style={({ pressed }) => [styles.chip, selected ? styles.chipSelected : styles.chipIdle, pressed && styles.pressed]}
            >
              {Platform.OS === 'ios' ? (
                <BlurView intensity={30} tint="dark" style={StyleSheet.absoluteFill} />
              ) : null}
              <View style={[StyleSheet.absoluteFill, { backgroundColor: selected ? SELECTED_FILL : IDLE_FILL }]} />
              {idea.isTemplate ? (
                <SparkleIcon size={10} color={selected ? colors.emberInk : '#D4703E'} />
              ) : null}
              <AppText variant="link" color={colors.bone}>
                {idea.label}
              </AppText>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

const IDLE_FILL = 'rgba(20,18,17,0.32)';
const SELECTED_FILL = 'rgba(194,90,46,0.72)';

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 14 },
  row: { paddingHorizontal: 14, gap: 8 },
  chip: {
    height: 34,
    paddingHorizontal: 13,
    borderRadius: radii.pill,
    borderWidth: 1,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    boxShadow: '0px 4px 14px rgba(0,0,0,0.18)',
  } as ViewStyle,
  chipIdle: { borderColor: 'rgba(255,255,255,0.22)' },
  chipSelected: { borderColor: 'rgba(212,112,62,0.9)' },
  pressed: { opacity: 0.75 },
});
