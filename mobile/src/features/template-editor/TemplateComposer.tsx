// mobile/src/features/template-editor/TemplateComposer.tsx
//
// The guided editor's bottom panel (Design/design_handoff_template_upload_
// flow 1e-1i, 1g, 1o) — what EditorScreen renders in its tray slot instead
// of the ordinary prompt row when it was opened from a template.
//
// Top to bottom: the attachments tray (when open), an inline generation
// error, the top row (attachment stack + Add on the left; "Edit as text",
// Higher quality and — while typing — Done on the right, all on one line),
// then the full-width prompt field, whose send button carries the credit
// cost that will actually be charged.
//
// The field is either the GUIDED sentence (fixed text, image tags, blanks)
// or, after "Edit as text", plain text with "@Photo N" mentions — one way,
// there is no route back for this edit. Mentions are atomic
// (domain/templates.ts's applyAtomicMentions), typing "@" offers the
// attached slots, and a mentioned slot with no image in it is listed above
// the field as an "Upload image" tag, since React Native's TextInput cannot
// draw one inline.
import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Image } from 'expo-image';
import { bone, colors, emberA, family, radii, white } from '../../design';
import { AppText } from '../../design/components/AppText';
import { QualityToggle } from '../../design/components/QualityToggle';
import { TextButton } from '../../design/components/TextButton';
import { PencilIcon } from '../../design/icons/pencil';
import { SparkleIcon } from '../../design/icons/sparkle';
import { blankValue, expandOptional, mentionFor } from '../../domain/templates';
import { inputFor, resolveValue } from '../../domain/templateInputs';
import { addTile, currentIdea, missingSlots, slotLabel } from '../../domain/templateEditor';
import type { TemplateEditorAction, TemplateEditorState } from '../../domain/templateEditor';
import type { ImageRole, TemplateSpec } from '../../domain/templates';
import { AttachmentStack, AttachmentTray } from './Attachments';
import type { StackItem } from './Attachments';
import { GuidedSentence, UploadTag } from './GuidedSentence';
import type { GuidedSentenceHandle } from './GuidedSentence';

const FULL_LINE = 22.5;
const FULL_MAX_LINES = 3;

export interface TemplateComposerHandle {
  dismissKeyboard(): void;
  /** Focuses the text field (full mode) — the editor puts the caret back
   *  after brush mode closes. */
  focus(): void;
}

interface TemplateComposerProps {
  spec: TemplateSpec;
  state: TemplateEditorState;
  dispatch: (action: TemplateEditorAction) => void;
  stackItems: StackItem[];
  highQuality: boolean;
  onHighQualityChange: (value: boolean) => void;
  cost: number;
  sendEnabled: boolean;
  onSend: () => void;
  error: string | null;
  onRetry: () => void;
  focused: boolean;
  onFocusChange: (focused: boolean) => void;
  onRequestFill: (role: ImageRole | number) => void;
  /** Slots the tray offers no − for. The ordinary editor locks Photo 1: it
   *  is the photo the editor is open on, not an attachment. */
  lockedSlots?: number[];
}

export const TemplateComposer = forwardRef<TemplateComposerHandle, TemplateComposerProps>(function TemplateComposer(
  {
    spec,
    state,
    dispatch,
    stackItems,
    highQuality,
    onHighQualityChange,
    cost,
    sendEnabled,
    onSend,
    error,
    onRetry,
    focused,
    onFocusChange,
    onRequestFill,
    lockedSlots = [],
  },
  ref
) {
  const sentenceRef = useRef<GuidedSentenceHandle>(null);
  const fullRef = useRef<TextInput>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  // Set only right after a mention is inserted, to put the caret after it;
  // otherwise the field's selection is left alone — a controlled selection
  // fights the caret on every keystroke on iOS.
  const [forcedSelection, setForcedSelection] = useState<{ start: number; end: number } | undefined>(undefined);
  const guided = state.mode === 'guided';
  const idea = currentIdea(spec, state);

  const dismiss = () => {
    sentenceRef.current?.blurAll();
    fullRef.current?.blur();
    Keyboard.dismiss();
  };
  useImperativeHandle(ref, () => ({ dismissKeyboard: dismiss, focus: () => fullRef.current?.focus() }));

  // Return moves to the next empty blank; on the last one it dismisses.
  // The sentence as the guided view draws it: optional fragments in place.
  const sentence = expandOptional(idea.segments);
  const isEmptyField = (s: (typeof sentence)[number]) => {
    if (s.kind === 'list') return resolveValue(s.key, state.blanks, spec.inputs).length === 0;
    if (s.kind !== 'blank') return false;
    return inputFor(spec.inputs, s.key)
      ? resolveValue(s.key, state.blanks, spec.inputs, s.defaultValue).length === 0
      : blankValue(s, state.blanks).trim().length === 0;
  };
  const submitBlank = (segmentIndex: number) => {
    const next = sentence.findIndex((s, i) => i > segmentIndex && isEmptyField(s));
    if (next >= 0) sentenceRef.current?.focusBlank(next);
    else dismiss();
  };

  // "@" just typed at the caret: offer the attached slots.
  const mentionQuery =
    !guided && focused && selection.start === selection.end && state.fullText[selection.start - 1] === '@';
  const insertMention = (slot: number) => {
    const at = selection.start - 1;
    const insert = `${mentionFor(slot)} `;
    const text = state.fullText.slice(0, at) + insert + state.fullText.slice(selection.start);
    dispatch({ type: 'setFullText', text });
    const caret = at + insert.length;
    setSelection({ start: caret, end: caret });
    setForcedSelection({ start: caret, end: caret });
  };

  const missingInFull = guided ? [] : missingSlots(spec, state);
  const tile = addTile(spec, state);

  return (
    <View style={styles.panel}>
      {state.trayOpen && stackItems.length > 0 ? (
        <AttachmentTray
          items={stackItems}
          onRemove={(slot) => dispatch({ type: 'removeSlot', slot })}
          lockedSlots={lockedSlots}
          onClose={() => dispatch({ type: 'toggleTray' })}
        />
      ) : null}

      <View style={styles.topRow}>
        <AttachmentStack
          items={stackItems}
          trayOpen={state.trayOpen}
          onToggle={() => dispatch({ type: 'toggleTray' })}
          add={
            tile === null
              ? null
              : tile.kind === 'fill'
                ? { kind: 'fill', label: slotLabel(state, tile.slot) }
                : tile
          }
          onAdd={() => {
            if (tile?.kind === 'fill') onRequestFill(tile.slot);
            else dispatch({ type: 'requestExtra' });
          }}
        />
        <View style={styles.topRight}>
          {guided && !focused ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Edit as text"
                accessibilityHint="Turns the prompt into plain text you can rewrite. This can't be undone for this edit."
                hitSlop={8}
                onPress={() => dispatch({ type: 'convertToFull' })}
                style={({ pressed }) => [styles.editAsText, pressed && styles.pressed]}
              >
                <PencilIcon size={12} />
                <AppText variant="fine" color={bone(0.75)} numberOfLines={1}>
                  Edit as text
                </AppText>
              </Pressable>
              <View style={styles.divider} />
            </>
          ) : null}
          <QualityToggle value={highQuality} onValueChange={onHighQualityChange} label="Higher quality" showCost={false} />
          {focused ? (
            <TextButton label="Done" color="#D4703E" accessibilityHint="Dismisses the keyboard" onPress={dismiss} />
          ) : null}
        </View>
      </View>

      {error ? (
        <View style={styles.errorRow} accessibilityLiveRegion="polite">
          <AppText variant="fine" color="#E5873F" style={styles.errorText}>
            {error}
          </AppText>
          <TextButton label="Retry" variant="fine" color="#E5873F" onPress={onRetry} />
        </View>
      ) : null}

      {missingInFull.length > 0 ? (
        <View style={styles.missingRow}>
          {missingInFull.map((slot) => (
            <UploadTag key={slot} label={`Photo ${slot}`} onPress={() => onRequestFill(slot)} />
          ))}
          <AppText variant="fine" color={colors.boneSecondary}>
            {missingInFull.length === 1 ? 'is mentioned but empty' : 'are mentioned but empty'}
          </AppText>
        </View>
      ) : null}

      {mentionQuery ? (
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={styles.mentionRow}>
          {stackItems.map((item) => (
            <Pressable
              key={item.slot}
              accessibilityRole="button"
              accessibilityLabel={`Mention Photo ${item.slot}`}
              onPress={() => insertMention(item.slot)}
              style={({ pressed }) => [styles.mentionChip, pressed && styles.pressed]}
            >
              <Image source={{ uri: item.attachment.thumbUri ?? item.attachment.uri }} style={styles.mentionThumb} contentFit="cover" />
              <AppText variant="link" color={colors.bone}>
                {`Photo ${item.slot}`}
              </AppText>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      <View style={styles.field}>
        <View style={styles.fieldContent}>
          {guided ? (
            <GuidedSentence
              ref={sentenceRef}
              segments={sentence}
              inputs={spec.inputs}
              values={state.blanks}
              slots={state.slots}
              focusedKey={focusedKey}
              onFocusBlank={(key) => {
                setFocusedKey(key);
                onFocusChange(true);
              }}
              onBlurBlank={(key) => {
                setFocusedKey((k) => (k === key ? null : k));
                // A blur is followed by the next blank's focus in the same
                // tick when Return moves on, so settle before reporting.
                setTimeout(() => {
                  if (!TextInput.State.currentlyFocusedInput()) onFocusChange(false);
                }, 0);
              }}
              onChangeBlank={(key, value) => dispatch({ type: 'setBlank', key, value })}
              onSubmitBlank={submitBlank}
              onPressMissing={(role) => onRequestFill(role)}
            />
          ) : (
            <TextInput
              ref={fullRef}
              value={state.fullText}
              onChangeText={(text) => dispatch({ type: 'setFullText', text })}
              selection={forcedSelection}
              onSelectionChange={(e) => {
                setSelection(e.nativeEvent.selection);
                setForcedSelection(undefined);
              }}
              onFocus={() => onFocusChange(true)}
              onBlur={() => onFocusChange(false)}
              multiline
              scrollEnabled
              placeholder="Describe an edit"
              placeholderTextColor={colors.bonePlaceholder}
              accessibilityLabel="Prompt"
              accessibilityHint="Mention an attached image as @Photo and its number"
              maxFontSizeMultiplier={1.2}
              style={styles.fullInput}
            />
          )}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Generate, ${cost} credits`}
          accessibilityState={{ disabled: !sendEnabled }}
          accessibilityHint={sendEnabled ? 'Applies this prompt to your photo' : 'Fill in the prompt and every image first'}
          hitSlop={6}
          onPress={sendEnabled ? onSend : undefined}
          style={[styles.send, sendEnabled ? styles.sendOn : styles.sendOff]}
        >
          <SparkleIcon size={13} color={sendEnabled ? colors.emberInk : colors.boneDisabled} />
          <AppText variant="costTag" color={sendEnabled ? colors.emberInk : colors.boneDisabled} style={styles.sendCost}>
            {String(cost)}
          </AppText>
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { gap: 14 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  topRight: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  editAsText: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  divider: { width: 1, height: 16, backgroundColor: colors.hairlineDark },
  errorRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: -4 },
  errorText: { flex: 1 },
  missingRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  mentionRow: { gap: 8 },
  mentionChip: {
    height: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 3,
    paddingRight: 10,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    backgroundColor: white(0.05),
  },
  mentionThumb: { width: 24, height: 24, borderRadius: 5 },
  field: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    borderRadius: radii.project,
    borderWidth: 1,
    borderColor: emberA(0.55),
    backgroundColor: colors.fieldFill,
    paddingTop: 5,
    paddingBottom: 5,
    paddingRight: 5,
    paddingLeft: 14,
    minHeight: 47,
  },
  fieldContent: { flex: 1, justifyContent: 'center', minHeight: 36 },
  fullInput: {
    fontFamily: family.sans,
    fontSize: 15.5,
    lineHeight: FULL_LINE,
    color: colors.bone,
    includeFontPadding: false,
    paddingTop: 6.5,
    paddingBottom: 6.5,
    paddingHorizontal: 0,
    maxHeight: FULL_LINE * FULL_MAX_LINES + 13,
    textAlignVertical: 'top',
  },
  send: {
    height: 36,
    paddingLeft: 10,
    paddingRight: 11,
    borderRadius: radii.tile,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sendOn: { backgroundColor: colors.ember },
  sendOff: { backgroundColor: colors.fillDark08 },
  sendCost: { fontSize: 13, lineHeight: 16, fontVariant: ['tabular-nums'] },
  pressed: { opacity: 0.6 },
});
