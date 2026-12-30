// mobile/src/features/template-editor/TemplateTextFields.tsx
//
// What a template asks for beyond the photo, as a form on Template upload —
// so a template whose point is its words (a banner, a caption, hashtags, a
// list of hobbies) can be finished on that screen without a trip to the
// editor.
//
// One field per key, in sentence order (domain/templateInputs.ts `fieldsOf`):
//   text    — one line (or several), with its limit, optionally a hashtag;
//   list    — items added one at a time, shown as chips, with suggestions;
//   choice  — one of a few options.
// Values are the same `BlankValues` the editor's guided sentence uses, keyed
// the same way, so what is typed here is what the editor opens with and vice
// versa. A list is its items joined by LIST_SEPARATOR.
//
// A field the template declares says REQUIRED or OPTIONAL. A plain blank (no
// declared input) looks and behaves as it always did: empty, with the
// reference's own words (its default) as the placeholder — typed out and
// swapped for the template's other `examples` by useTypewriter — and a field
// left empty means "use the sample".
import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { bone, colors, emberA, family, radii } from '../../design';
import { AppText } from '../../design/components/AppText';
import { CloseIcon } from '../../design/icons/close';
import { useTypewriter } from './useTypewriter';
import type { BlankValues } from '../../domain/templates';
import {
  DEFAULT_ITEM_MAX,
  DEFAULT_TEXT_MAX,
  applyTransform,
  cleanList,
  inputIssue,
  joinItems,
  labelFromPlaceholder,
} from '../../domain/templateInputs';
import type { ChoiceInput, ListInput, TemplateField, TextInput as TextSpec } from '../../domain/templateInputs';

export interface TemplateTextFieldsHandle {
  focusFirst(): void;
}

interface TemplateTextFieldsProps {
  fields: TemplateField[];
  values: BlankValues;
  onChange: (key: string, value: string) => void;
  /** Return on the last field. */
  onSubmit: () => void;
  editable?: boolean;
  /** The spec's `examples`, by blank key. */
  examples?: Record<string, string[]>;
}

/** "your banner text" -> "BANNER TEXT", "a battery level" -> "BATTERY LEVEL". */
export function fieldLabel(placeholder: string): string {
  return labelFromPlaceholder(placeholder);
}

/** The focused, empty field's placeholder — the same on every field: the
 *  label above already says what the text is for. */
export const WRITE_PROMPT = 'Type your text';

/** Match the case the reference's own words are written in: a caption in
 *  capitals keeps the caps lock on, a lowercase username stays lowercase. */
function capitalizationFor(sample: string): 'none' | 'sentences' | 'characters' {
  const letters = sample.replace(/[^A-Za-z]/g, '');
  if (letters.length === 0) return 'sentences';
  if (letters === letters.toUpperCase()) return 'characters';
  if (letters === letters.toLowerCase()) return 'none';
  return 'sentences';
}

export const TemplateTextFields = forwardRef<TemplateTextFieldsHandle, TemplateTextFieldsProps>(
  function TemplateTextFields({ fields, values, onChange, onSubmit, editable = true, examples = {} }, ref) {
    const inputs = useRef<(TextInput | null)[]>([]);

    useImperativeHandle(ref, () => ({ focusFirst: () => inputs.current[0]?.focus() }));

    return (
      <View style={styles.list}>
        {fields.map((field, i) => {
          const isLast = i === fields.length - 1;
          const focusNext = () => (isLast ? onSubmit() : inputs.current[i + 1]?.focus());
          const common = {
            editable,
            isLast,
            inputRef: (node: TextInput | null) => {
              inputs.current[i] = node;
            },
            onSubmit: focusNext,
          };
          const input = field.input;
          if (input.kind === 'list') {
            return (
              <ListField
                key={field.key}
                input={input}
                declared={!field.legacy}
                value={values[field.key] ?? ''}
                onChange={(v) => onChange(field.key, v)}
                {...common}
              />
            );
          }
          if (input.kind === 'choice') {
            return (
              <ChoiceField
                key={field.key}
                input={input}
                value={values[field.key] ?? ''}
                editable={editable}
                onChange={(v) => onChange(field.key, v)}
              />
            );
          }
          return (
            <TextField
              key={field.key}
              input={input}
              declared={!field.legacy}
              value={values[field.key] ?? ''}
              examples={[...(input.examples ?? []), ...(examples[field.key] ?? [])]}
              // Two fields typing in lockstep reads as one effect twice.
              startDelay={i * 1100}
              onChange={(text) => onChange(field.key, text)}
              {...common}
            />
          );
        })}
      </View>
    );
  }
);

function RequirementTag({ required, focused }: { required: boolean; focused: boolean }) {
  return (
    <AppText variant="slotTag" color={focused ? '#D4703E' : bone(required ? 0.8 : 0.4)}>
      {required ? 'REQUIRED' : 'OPTIONAL'}
    </AppText>
  );
}

function TextField({
  input: spec,
  declared,
  value,
  examples,
  startDelay,
  isLast,
  editable,
  inputRef,
  onChange,
  onSubmit,
}: {
  input: TextSpec;
  /** The template declared this field; a plain blank keeps its old look. */
  declared: boolean;
  value: string;
  examples: string[];
  startDelay: number;
  isLast: boolean;
  editable: boolean;
  inputRef: (node: TextInput | null) => void;
  onChange: (text: string) => void;
  onSubmit: () => void;
}) {
  const input = useRef<TextInput | null>(null);
  const [focused, setFocused] = useState(false);
  const required = spec.required && spec.default === undefined;
  const max = spec.maxLength ?? DEFAULT_TEXT_MAX;
  const label = spec.label ?? labelFromPlaceholder(spec.placeholder ?? 'text');
  const sample = spec.default ?? '';
  const phrases = required || sample.length === 0 ? [spec.placeholder ?? WRITE_PROMPT] : [sample, ...examples];
  // Only while the field is empty AND not focused. Focus is the user about to
  // write: the samples give way to a plain, still prompt (`WRITE_PROMPT`), so
  // nothing moves beside the caret and the field reads as theirs.
  // Left empty and blurred, the typewriter starts again.
  const typed = useTypewriter(phrases, value.length === 0 && !focused && phrases.length > 1, startDelay);
  const placeholder = focused ? WRITE_PROMPT : typed;
  const issue = value.trim().length > 0 ? inputIssue(spec, value) : null;

  return (
    <Pressable
      // The whole card is the target, not just the one line of text.
      onPress={() => input.current?.focus()}
      accessible={false}
      style={[
        styles.field,
        focused && styles.fieldFocused,
        required && !focused && value.trim().length === 0 && styles.fieldEmpty,
        issue !== null && styles.fieldInvalid,
      ]}
    >
      <View style={styles.labelRow}>
        <View style={styles.labelGroup}>
          <AppText variant="slotTag" color={focused ? '#D4703E' : bone(0.55)}>
            {label}
          </AppText>
          {declared ? <RequirementTag required={required} focused={focused} /> : null}
        </View>
        {focused && declared ? (
          <AppText variant="slotTag" color={bone(0.4)}>
            {`${value.length}/${max}`}
          </AppText>
        ) : null}
        {value.length > 0 && focused ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Clear ${label.toLowerCase()}`}
            hitSlop={10}
            onPress={() => onChange('')}
            style={styles.clear}
          >
            <CloseIcon size={8} color={colors.stage} />
          </Pressable>
        ) : null}
      </View>
      <TextInput
        ref={(node) => {
          input.current = node;
          inputRef(node);
        }}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        placeholderTextColor={colors.bonePlaceholder}
        selectionColor={colors.ember}
        cursorColor={colors.ember}
        keyboardAppearance="dark"
        autoCapitalize={
          spec.transform === 'hashtag' || spec.transform === 'lowercase'
            ? 'none'
            : spec.transform === 'uppercase'
              ? 'characters'
              : capitalizationFor(sample || spec.placeholder || '')
        }
        autoCorrect={false}
        multiline={spec.multiline === true}
        returnKeyType={isLast ? 'done' : 'next'}
        // `submit` on every field but the last: Return walks to the next
        // field without dropping the keyboard in between.
        submitBehavior={isLast ? 'blurAndSubmit' : 'submit'}
        onSubmitEditing={onSubmit}
        editable={editable}
        maxLength={max}
        // Read the sample, not whatever fraction of a phrase is on screen.
        accessibilityLabel={label.toLowerCase()}
        accessibilityHint={
          required ? 'Required' : sample.length > 0 ? `Leave empty to use "${sample}"` : 'Optional'
        }
        style={[styles.input, spec.multiline === true && styles.inputMultiline]}
      />
      {issue ? (
        <AppText variant="slotTag" color="#D4703E" accessibilityRole="alert">
          {issue}
        </AppText>
      ) : null}
    </Pressable>
  );
}

function ListField({
  input: spec,
  declared,
  value,
  isLast,
  editable,
  inputRef,
  onChange,
  onSubmit,
}: {
  input: ListInput;
  declared: boolean;
  value: string;
  isLast: boolean;
  editable: boolean;
  inputRef: (node: TextInput | null) => void;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  const input = useRef<TextInput | null>(null);
  const [focused, setFocused] = useState(false);
  // What is being typed and not yet added as an item.
  const [draft, setDraft] = useState('');
  const itemMax = spec.itemMaxLength ?? DEFAULT_ITEM_MAX;
  const items = cleanList(value, spec);
  const full = items.length >= spec.max;
  const label = spec.label ?? labelFromPlaceholder(spec.itemLabel ?? 'items');
  const noun = spec.itemLabel ?? 'item';
  const min = Math.max(1, spec.min ?? 1);
  const issue = items.length > 0 ? inputIssue(spec, value) : null;
  const suggestions = (spec.suggestions ?? []).filter(
    (s) => !items.some((i) => i.toLowerCase() === applyTransform(spec.itemTransform, s.trim()).toLowerCase())
  );

  /** Adds `text` (which may hold several items separated by commas). */
  const add = (text: string) => {
    const incoming = text.split(',').map((t) => t.trim()).filter((t) => t.length > 0);
    if (incoming.length === 0) return;
    onChange(joinItems([...items, ...incoming]));
  };
  const commit = () => {
    add(draft);
    setDraft('');
  };
  const remove = (index: number) => onChange(joinItems(items.filter((_, i) => i !== index)));

  return (
    <View style={[styles.field, focused && styles.fieldFocused, issue !== null && styles.fieldInvalid]}>
      <View style={styles.labelRow}>
        <View style={styles.labelGroup}>
          <AppText variant="slotTag" color={focused ? '#D4703E' : bone(0.55)}>
            {label}
          </AppText>
          {declared ? <RequirementTag required={spec.required} focused={focused} /> : null}
        </View>
        <AppText variant="slotTag" color={bone(0.4)}>
          {`${items.length}/${spec.max}`}
        </AppText>
      </View>
      {items.length > 0 ? (
        <View style={styles.chips}>
          {items.map((item, i) => (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${item}`}
              disabled={!editable}
              onPress={() => remove(i)}
              style={({ pressed }) => [styles.chip, styles.chipOn, pressed && styles.pressed]}
            >
              <AppText variant="link" color={colors.bone}>
                {item}
              </AppText>
              <CloseIcon size={8} color={bone(0.7)} />
            </Pressable>
          ))}
        </View>
      ) : null}
      {full ? null : (
        <TextInput
          ref={(node) => {
            input.current = node;
            inputRef(node);
          }}
          value={draft}
          onChangeText={(text) => {
            // A comma finishes an item, as Return does.
            if (text.includes(',')) {
              add(text);
              setDraft('');
            } else {
              setDraft(text);
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit();
          }}
          placeholder={items.length === 0 ? `Add a ${noun}` : `Add another ${noun}`}
          placeholderTextColor={colors.bonePlaceholder}
          selectionColor={colors.ember}
          cursorColor={colors.ember}
          keyboardAppearance="dark"
          autoCapitalize={spec.itemTransform === 'hashtag' || spec.itemTransform === 'lowercase' ? 'none' : 'sentences'}
          autoCorrect={false}
          returnKeyType={isLast && items.length >= min ? 'done' : 'next'}
          // Keep the keyboard up so several items go in one after another.
          submitBehavior="submit"
          onSubmitEditing={() => {
            commit();
            if (isLast && items.length + (draft.trim().length > 0 ? 1 : 0) >= min) onSubmit();
          }}
          editable={editable}
          maxLength={itemMax}
          accessibilityLabel={`Add a ${noun}`}
          accessibilityHint={`${items.length} of ${spec.max} added`}
          style={styles.input}
        />
      )}
      {suggestions.length > 0 && !full ? (
        <View style={styles.chips}>
          {suggestions.map((suggestion) => (
            <Pressable
              key={suggestion}
              accessibilityRole="button"
              accessibilityLabel={`Add ${suggestion}`}
              disabled={!editable}
              onPress={() => add(suggestion)}
              style={({ pressed }) => [styles.chip, pressed && styles.pressed]}
            >
              <AppText variant="link" color={bone(0.7)}>
                {`+ ${suggestion}`}
              </AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
      {issue ? (
        <AppText variant="slotTag" color="#D4703E" accessibilityRole="alert">
          {issue}
        </AppText>
      ) : null}
      {!issue && spec.required && items.length < min ? (
        <AppText variant="slotTag" color={bone(0.4)}>{`Add at least ${min}`}</AppText>
      ) : null}
    </View>
  );
}

function ChoiceField({
  input: spec,
  value,
  editable,
  onChange,
}: {
  input: ChoiceInput;
  value: string;
  editable: boolean;
  onChange: (value: string) => void;
}) {
  const current = spec.options.some((o) => o.value === value) ? value : (spec.default ?? '');
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <View style={styles.labelGroup}>
          <AppText variant="slotTag" color={bone(0.55)}>
            {spec.label ?? 'CHOOSE'}
          </AppText>
          <RequirementTag required={spec.required && spec.default === undefined} focused={false} />
        </View>
      </View>
      <View style={styles.chips}>
        {spec.options.map((option) => {
          const on = option.value === current;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={option.label}
              disabled={!editable}
              onPress={() => onChange(option.value)}
              style={({ pressed }) => [styles.chip, on && styles.chipOn, pressed && styles.pressed]}
            >
              <AppText variant="link" color={on ? colors.bone : bone(0.7)}>
                {option.label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  field: {
    paddingTop: 12,
    paddingBottom: 13,
    paddingHorizontal: 16,
    borderRadius: radii.button,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    backgroundColor: colors.buttonDark,
    gap: 6,
  },
  fieldFocused: {
    borderColor: '#D4703E',
    backgroundColor: emberA(0.08),
    boxShadow: '0px 0px 0px 3px rgba(194,90,46,0.18)',
  },
  /** A required field left empty is what keeps Generate off — say so on the
   *  field itself. */
  fieldEmpty: { borderStyle: 'dashed', borderColor: colors.dashedDark },
  fieldInvalid: { borderColor: '#D4703E' },
  labelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 14, gap: 8 },
  labelGroup: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  clear: {
    width: 16,
    height: 16,
    borderRadius: radii.pill,
    backgroundColor: bone(0.55),
    alignItems: 'center',
    justifyContent: 'center',
  },
  input: {
    fontFamily: family.sans,
    fontSize: 17,
    color: colors.bone,
    padding: 0,
    minHeight: 24,
    includeFontPadding: false,
  },
  inputMultiline: { minHeight: 60, textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  chipOn: { borderColor: colors.emberBorder, backgroundColor: emberA(0.12) },
  pressed: { opacity: 0.6 },
});
