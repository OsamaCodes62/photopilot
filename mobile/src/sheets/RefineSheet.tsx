// mobile/src/sheets/RefineSheet.tsx
//
// Step 24. A 34x44 thumbnail of the current version beside "What next?"
// (serif 22px) and "Refining <versionLabel> · <truncated prompt>". A
// pre-focused field, four suggestion chips, and a full-width "Refine"
// button with the ember sparkle. No message bubbles, no transcript, no
// avatars — the design is explicit that the "conversation" is the version
// rail, not a chat log.
//
// The prototype's textarea has no onFocus handler and is merely *styled*
// as focused — "pre-focused" is a production instruction, not something to
// port literally, so this wires a real `autoFocus` on a plain TextInput
// rather than reusing design/components/PromptInput.tsx (whose
// placeholder-rotation-while-unfocused-and-empty behaviour never applies
// here, since the field starts focused).
import React from 'react';
import { Image } from 'expo-image';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { colors, radii, touch, type } from '../design';
import { AppText } from '../design/components/AppText';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { SparkleIcon } from '../design/icons/sparkle';

const SUGGESTIONS = ['Brighter', 'Warmer light', 'Sharper', 'Less intense'];
const THUMB = { width: 34, height: 44 };

interface RefineSheetProps {
  currentThumbUri: string;
  versionLabel: string; // domain/selectors.ts's versionLabel(p, activeVersionIndex)
  truncatedPrompt: string;
  value: string;
  onChangeText: (text: string) => void;
  onSuggestionPress: (suggestion: string) => void;
  onRefine: () => void;
}

export function RefineSheet({
  currentThumbUri,
  versionLabel,
  truncatedPrompt,
  value,
  onChangeText,
  onSuggestionPress,
  onRefine,
}: RefineSheetProps) {
  return (
    <View style={styles.container}>
      <View style={styles.header}>
        {/* A 34x44 thumbnail of the version named in the line beside it —
            decoration for that text, not information of its own. */}
        <Image
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          source={{ uri: currentThumbUri }}
          style={styles.thumb}
          contentFit="cover"
        />
        <View style={styles.headerText}>
          <AppText variant="refineTitle" color={colors.bone} accessibilityRole="header">
            What next?
          </AppText>
          <AppText variant="secondary" color={colors.boneSecondary} numberOfLines={1}>
            Refining {versionLabel} · {truncatedPrompt}
          </AppText>
        </View>
      </View>

      <TextInput
        accessibilityLabel="Describe what to change"
        accessibilityHint={`Refines ${versionLabel}. Type a change, then activate Refine`}
        value={value}
        onChangeText={onChangeText}
        autoFocus
        multiline
        placeholder="Describe what to change"
        placeholderTextColor={colors.bonePlaceholder}
        style={[type.input, styles.input]}
      />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {SUGGESTIONS.map((suggestion) => (
          <Pressable
            key={suggestion}
            accessibilityRole="button"
            accessibilityLabel={suggestion}
            accessibilityHint="Puts this wording into the description field"
            style={styles.chip}
            onPress={() => onSuggestionPress(suggestion)}
          >
            <AppText variant="chip" color={colors.bone}>
              {suggestion}
            </AppText>
          </Pressable>
        ))}
      </ScrollView>

      <PrimaryButton
        label="Refine"
        accessibilityLabel="Refine this edit"
        accessibilityHint="Runs the change you described on the current version"
        onPress={onRefine}
        icon={<SparkleIcon size={17} color={colors.emberInk} />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 20,
    gap: 16,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  thumb: {
    width: THUMB.width,
    height: THUMB.height,
    borderRadius: radii.thumb,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  input: {
    minHeight: 86,
    borderRadius: radii.input,
    backgroundColor: colors.fieldFill,
    borderWidth: 1,
    borderColor: colors.emberBorder,
    color: colors.bone,
    paddingHorizontal: 16,
    paddingVertical: 12,
    textAlignVertical: 'top',
  },
  chips: {
    gap: 8,
  },
  chip: {
    height: touch.chip,
    borderRadius: radii.pill,
    paddingHorizontal: 14,
    justifyContent: 'center',
    backgroundColor: colors.fillDark,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
});
