// mobile/src/features/template-editor/GuidedSentence.tsx
//
// The guided prompt (Design/design_handoff_template_upload_flow 1e, 1h, 1j):
// the template's sentence as fixed text, with its images as inline tags and
// its blanks as small inline text fields — the only parts the user edits.
//
// React Native cannot put a TextInput inside a Text run, so the sentence is
// a wrapping row: every word its own box, every tag and blank a box beside
// them (domain/templates.ts's `tokenizeSentence` does the splitting). On a
// 36pt line that reads as one paragraph with chips in it, which is what the
// handoff draws; the line height is what lets a 30pt tag or field sit in a
// line of text without pushing the lines apart.
//
// A blank grows with what is typed in it — measured, not estimated, by an
// invisible copy of its text — and is capped at the row's width, past which
// it scrolls inside itself.
import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { bone, colors, emberA, family, radii, white } from '../../design';
import { AppText } from '../../design/components/AppText';
import { PlusIcon } from '../../design/icons/plus';
import { blankValue, expandOptional, roleLabel, slotForRole, tokenizeSentence } from '../../domain/templates';
import type { BlankValues, ImageRole, TemplateSegment } from '../../domain/templates';
import { LIST_SEPARATOR, inputFor } from '../../domain/templateInputs';
import type { TemplateInput } from '../../domain/templateInputs';
import type { SlotState } from '../../domain/templateEditor';

const FONT_SIZE = 15.5;
const LINE = 36;
const TOKEN_HEIGHT = 30;
/** The width of a space at this size — spaces are margins, see the token
 *  comment in domain/templates.ts. */
const SPACE = 4.5;
const BLANK_PADDING = 8;
const MIN_BLANK_CHARS = 4;

export interface GuidedSentenceHandle {
  /** Focuses a blank by segment index — Return's "next empty blank". */
  focusBlank(segmentIndex: number): void;
  blurAll(): void;
}

interface GuidedSentenceProps {
  /** The sentence with optional fragments expanded in place
   *  (`expandOptional`): `onSubmitBlank` and `focusBlank` index into it. */
  segments: TemplateSegment[];
  /** The template's declared inputs — what makes a blank a choice. */
  inputs?: TemplateInput[];
  values: BlankValues;
  slots: SlotState;
  focusedKey: string | null;
  onFocusBlank: (key: string) => void;
  onBlurBlank: (key: string) => void;
  onChangeBlank: (key: string, value: string) => void;
  /** Return in a blank; the parent decides where focus goes next. */
  onSubmitBlank: (segmentIndex: number) => void;
  /** Tap on an "Upload image" tag. */
  onPressMissing: (role: ImageRole) => void;
}

export const GuidedSentence = forwardRef<GuidedSentenceHandle, GuidedSentenceProps>(function GuidedSentence(
  { segments: given, inputs: declared, values, slots, focusedKey, onFocusBlank, onBlurBlank, onChangeBlank, onSubmitBlank, onPressMissing },
  ref
) {
  const inputs = useRef<Record<number, TextInput | null>>({});
  useImperativeHandle(ref, () => ({
    focusBlank(segmentIndex) {
      inputs.current[segmentIndex]?.focus();
    },
    blurAll() {
      Object.values(inputs.current).forEach((input) => input?.blur());
    },
  }));

  // Already flat from the composer; flattening again is a no-op that keeps
  // this component safe to hand an unexpanded sentence.
  const segments = expandOptional(given);
  const tokens = tokenizeSentence(segments);
  const lastBlank = segments.reduce((last, s, i) => (s.kind === 'blank' || s.kind === 'list' ? i : last), -1);

  return (
    <View style={styles.row} accessibilityRole="text">
      {tokens.map((token, i) => {
        const spacing = token.spaceAfter ? styles.space : null;
        if (token.kind === 'word') {
          return (
            <Text key={i} maxFontSizeMultiplier={1.2} style={[styles.word, spacing]}>
              {token.text}
            </Text>
          );
        }
        if (token.kind === 'image') {
          const slot = slotForRole(token.role);
          const image = slots[slot];
          const label = roleLabel(token.role);
          return (
            <View key={i} style={[styles.tokenCell, spacing]}>
              {image ? (
                <View style={styles.tag} accessible accessibilityLabel={`${label} image`}>
                  <Image source={{ uri: image.thumbUri ?? image.uri }} style={styles.tagThumb} contentFit="cover" />
                  <AppText variant="link" color={colors.bone}>
                    {label}
                  </AppText>
                </View>
              ) : (
                <UploadTag label={label} onPress={() => onPressMissing(token.role)} />
              )}
            </View>
          );
        }
        if (token.kind === 'list') {
          const segment = segments[token.segmentIndex] as Extract<TemplateSegment, { kind: 'list' }>;
          // A list is typed as plain commas; underneath it is one item per
          // `LIST_SEPARATOR`, which is what the screens keep. The text a
          // person sees is exactly what they typed, so the caret never jumps.
          const raw = values[segment.key] ?? '';
          return (
            <View key={i} style={[styles.tokenCell, spacing]}>
              <BlankField
                ref={(input) => {
                  inputs.current[token.segmentIndex] = input;
                }}
                value={raw.split(LIST_SEPARATOR).join(',')}
                placeholder={`${segment.placeholder} (comma separated)`}
                focused={focusedKey === segment.key}
                isLast={token.segmentIndex === lastBlank}
                onFocus={() => onFocusBlank(segment.key)}
                onBlur={() => onBlurBlank(segment.key)}
                onChangeText={(v) => onChangeBlank(segment.key, v.split(',').join(LIST_SEPARATOR))}
                onSubmit={() => onSubmitBlank(token.segmentIndex)}
              />
            </View>
          );
        }
        const segment = segments[token.segmentIndex] as Extract<TemplateSegment, { kind: 'blank' }>;
        const declared_ = inputFor(declared, segment.key);
        if (declared_?.kind === 'choice') {
          // One of a few options: tapping steps to the next one.
          const current = values[segment.key] ?? declared_.default ?? '';
          const index = declared_.options.findIndex((o) => o.value === current);
          const label = index >= 0 ? declared_.options[index].label : segment.placeholder;
          const next = declared_.options[(index + 1) % declared_.options.length];
          return (
            <View key={i} style={[styles.tokenCell, spacing]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${segment.placeholder}: ${label}`}
                accessibilityHint="Changes to the next option"
                hitSlop={6}
                onPress={() => onChangeBlank(segment.key, next.value)}
                style={({ pressed }) => [styles.tag, index >= 0 ? styles.choiceSet : styles.uploadTag, pressed && styles.pressed]}
              >
                <AppText variant="link" color={colors.bone}>
                  {label}
                </AppText>
              </Pressable>
            </View>
          );
        }
        return (
          <View key={i} style={[styles.tokenCell, spacing]}>
            <BlankField
              ref={(input) => {
                inputs.current[token.segmentIndex] = input;
              }}
              value={blankValue(segment, values)}
              placeholder={segment.placeholder}
              focused={focusedKey === segment.key}
              isLast={token.segmentIndex === lastBlank}
              onFocus={() => onFocusBlank(segment.key)}
              onBlur={() => onBlurBlank(segment.key)}
              onChangeText={(v) => onChangeBlank(segment.key, v)}
              onSubmit={() => onSubmitBlank(token.segmentIndex)}
            />
          </View>
        );
      })}
    </View>
  );
});

/** The dashed tag a removed image leaves behind (1j). Tapping it opens the
 *  picker bound to exactly this spot in the sentence. */
export function UploadTag({ label, onPress, highlighted = false }: { label: string; onPress?: () => void; highlighted?: boolean }) {
  const content = (
    <>
      <View style={styles.uploadSquare}>
        <PlusIcon size={12} strokeWidth={2} color={colors.stage} />
      </View>
      <AppText variant="link" color={colors.bone}>
        {highlighted ? label : 'Upload image'}
      </AppText>
    </>
  );
  if (!onPress) {
    return <View style={[styles.tag, styles.uploadTag, highlighted && styles.uploadHighlighted]}>{content}</View>;
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Upload image for ${label}`}
      accessibilityHint="Chooses an image for this spot in the prompt"
      hitSlop={6}
      onPress={onPress}
      style={({ pressed }) => [styles.tag, styles.uploadTag, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

interface BlankFieldProps {
  value: string;
  placeholder: string;
  focused: boolean;
  isLast: boolean;
  onFocus: () => void;
  onBlur: () => void;
  onChangeText: (value: string) => void;
  onSubmit: () => void;
}

const BlankField = forwardRef<TextInput, BlankFieldProps>(function BlankField(
  { value, placeholder, focused, isLast, onFocus, onBlur, onChangeText, onSubmit },
  ref
) {
  const [measured, setMeasured] = useState(0);
  const sample = value.length >= MIN_BLANK_CHARS ? value : value.length > 0 ? value.padEnd(MIN_BLANK_CHARS, 'n') : placeholder;
  const filled = value.trim().length > 0;
  return (
    <View>
      {/* Invisible copy of the text, laid out in a box far wider than it
          needs, whose first line's own width the field follows. Measuring
          the box itself would measure the field back (an absolute child is
          bounded by its parent), and the field could never grow. */}
      <Text
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        numberOfLines={1}
        maxFontSizeMultiplier={1.2}
        onTextLayout={(e) => setMeasured(e.nativeEvent.lines[0]?.width ?? 0)}
        style={[styles.blankText, styles.measure]}
      >
        {sample}
      </Text>
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        onSubmitEditing={onSubmit}
        submitBehavior="submit"
        returnKeyType={isLast ? 'done' : 'next'}
        placeholder={placeholder}
        placeholderTextColor={colors.bonePlaceholder}
        accessibilityLabel={placeholder}
        accessibilityHint="Part of the prompt you can change"
        maxFontSizeMultiplier={1.2}
        autoCorrect
        style={[
          styles.blankText,
          styles.blank,
          { width: measured > 0 ? measured + BLANK_PADDING * 2 + 2 : undefined },
          focused ? styles.blankFocused : filled ? styles.blankFilled : styles.blankEmpty,
        ]}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  word: {
    fontFamily: family.sans,
    fontSize: FONT_SIZE,
    lineHeight: LINE,
    color: colors.bone,
    includeFontPadding: false,
  },
  space: { marginRight: SPACE },
  tokenCell: { height: LINE, justifyContent: 'center', maxWidth: '100%' },
  tag: {
    height: TOKEN_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 3,
    paddingRight: 8,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    backgroundColor: white(0.05),
  },
  tagThumb: { width: 24, height: 24, borderRadius: 5 },
  uploadTag: { borderStyle: 'dashed', borderColor: bone(0.35), paddingRight: 10 },
  choiceSet: { paddingLeft: 10, paddingRight: 10, borderColor: colors.emberBorder, backgroundColor: emberA(0.12) },
  uploadHighlighted: { borderColor: '#D4703E', backgroundColor: emberA(0.16) },
  uploadSquare: {
    width: 24,
    height: 24,
    borderRadius: radii.xs,
    backgroundColor: colors.bone,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blankText: {
    fontFamily: family.sans,
    fontSize: FONT_SIZE,
    includeFontPadding: false,
  },
  measure: { position: 'absolute', opacity: 0, left: 0, top: 0, width: 2000 },
  blank: {
    height: TOKEN_HEIGHT,
    maxWidth: '100%',
    minWidth: 44,
    paddingHorizontal: BLANK_PADDING,
    paddingVertical: 0,
    borderRadius: radii.sm,
    borderWidth: 1,
    color: colors.bone,
    // Android centres a TextInput's text on its own line box, which is taller
    // than the font when the system font size is large: without an explicit
    // line height and vertical centring the text sat on the box's top edge
    // and was cut off by it.
    lineHeight: Math.round(FONT_SIZE * 1.2),
    textAlignVertical: 'center',
  },
  blankEmpty: { borderColor: colors.ember, backgroundColor: 'transparent' },
  blankFilled: { borderColor: colors.emberBorder, backgroundColor: emberA(0.12) },
  blankFocused: {
    borderColor: '#D4703E',
    backgroundColor: emberA(0.2),
    boxShadow: '0px 0px 0px 1px #D4703E',
  },
  pressed: { opacity: 0.6 },
});
