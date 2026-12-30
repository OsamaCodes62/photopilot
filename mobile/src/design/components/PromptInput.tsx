// mobile/src/design/components/PromptInput.tsx
//
// The repo's only TextInput besides features/text/TextPanel.tsx's
// text-overlay field (plan/05-milestone-1.md Step 10) — new work, not a
// port. Placeholder rotates every 3800ms only while unfocused AND empty;
// typing (or focusing) simply freezes it on whatever string is showing —
// RN's TextInput already hides the placeholder once `value` is non-empty,
// so nothing here needs to hide it separately.
//
// Height (48->86) and the focus border+glow animate together over one
// duration.photoShrink (320ms emphasized) — see ADR-003 row 23 for why that
// token, not a separate "inputGrow", is correct. The photo-shrink half of
// this focus behaviour (Step 19) is deliberately NOT wired here, so this
// component stays testable alone; a parent hooks onFocus/onBlur to drive it.
//
// design_handoff_brush_mask_edit_flow's field row folds the send button
// INTO this same rounded container (padding 8/8/8/14, button flush against
// the right edge) rather than beside it as a separate control — added here,
// not as a wrapper component, for exactly that reason. `onSubmit` is
// optional so the component's old shape (no button at all) still exists in
// principle, but EditorScreen.tsx — the only caller — always passes it.
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, ViewStyle } from 'react-native';
import { KeyboardEvents } from 'react-native-keyboard-controller';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { colors, curve, duration, radii, type } from '../index';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';
import { SparkleIcon } from '../icons/sparkle';

const PLACEHOLDERS = [
  'Remove the person behind me',
  'Replace the background with a beach',
  'Make the lighting warmer',
  'Make this look like a professional portrait',
  'Turn the grey sky into golden hour',
] as const;

const COLLAPSED_HEIGHT = 48;
const EXPANDED_HEIGHT = 86;

// The input's OWN line box, deliberately 26 rather than type.input's own
// 23.43 (16.5 x 1.42). On Android a lineHeight smaller than the font's
// natural line box doesn't just tighten the leading: RN hands it to a
// CustomLineHeightSpan that shrinks the line's ASCENT to fit, and every
// glyph taller than the cap height then gets its top sliced off by a flat
// horizontal line — "Replace the" rendering as "Repiace tne", which is
// exactly what the Android capture shows. 26 is comfortably above the
// natural box at this size, so the span only ever ADDS leading and can
// never clip. `includeFontPadding: false` is re-asserted on the input for
// the same reason (type.input's own base already sets it, but this is the
// style layer that wins, and the whole point here is to stop depending on
// a value arriving from two levels up).
const LINE_BOX = 26;

/** The point size `type.input` renders at, and the multiplier iOS's own line
 *  box works out to for it (SF's ascent .9552 + descent .2306 = 1.186x). */
const INPUT_FONT_SIZE = 16.5;
const IOS_NATURAL_LINE = INPUT_FONT_SIZE * 1.186;

/** LINE_BOX is deliberately taller than the font's natural line box (see
 *  above), and iOS stacks ALL of that surplus leading ABOVE the glyphs
 *  rather than splitting it evenly. In a wrap of exactly LINE_BOX that puts
 *  the one visible line noticeably below the field's centre — measured at
 *  3.3pt low in the collapsed 48pt field, which is what reads as "the text
 *  isn't centred". Giving back half the surplus re-centres it. Android's
 *  CustomLineHeightSpan distributes the extra leading itself, so it needs
 *  none of this. */
const IOS_LEADING_SHIFT = Platform.OS === 'ios' ? (LINE_BOX - IOS_NATURAL_LINE) / 2 : 0;

interface PromptInputProps {
  value: string;
  onChangeText: (text: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  style?: ViewStyle;
  /** Screen-reader name for the field. The visible affordance is a
   *  placeholder that CHANGES every 3800ms, so it cannot be the accessible
   *  name — a rotating name would be re-announced as a different control
   *  each time. Defaults to a stable description of the field's job. */
  accessibilityLabel?: string;
  accessibilityHint?: string;
  /** The trailing send button. Omit it and the field renders exactly as it
   *  did before this prop existed — EditorScreen.tsx, the only caller,
   *  always passes it; this is what used to be a separate full-width
   *  PrimaryButton ("Generate") in the tray footer, now folded into the
   *  field itself per the new design. Never actually disabled (see
   *  PrimaryButton.tsx's own note on that same rule) — `submitEnabled` only
   *  swaps the button's fill/icon color; EditorScreen's handler still runs
   *  on press either way and decides for itself what an empty field does. */
  onSubmit?: () => void;
  submitEnabled?: boolean;
  submitAccessibilityLabel?: string;
  submitAccessibilityHint?: string;
}

export const PromptInput = forwardRef<TextInput, PromptInputProps>(function PromptInput(
  {
    value,
    onChangeText,
    onFocus,
    onBlur,
    style,
    accessibilityLabel,
    accessibilityHint,
    onSubmit,
    submitEnabled = false,
    submitAccessibilityLabel,
    submitAccessibilityHint,
  },
  ref
) {
  const [placeholderIndex, setPlaceholderIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const focusProgress = useSharedValue(0);
  const reduceMotion = useReduceMotionEnabled();
  // The component needs the TextInput for itself now (the Android
  // back-button effect below has to blur it), so it keeps its own ref and
  // republishes it to the parent rather than handing `ref` straight to the
  // TextInput. EditorScreen only ever calls .focus() on what it gets back,
  // which is the same instance either way.
  const inputRef = useRef<TextInput | null>(null);
  useImperativeHandle(ref, () => inputRef.current as TextInput);

  // Android's hardware/gesture Back closes the soft keyboard WITHOUT
  // blurring the field — the IME swallows the press, so neither onBlur nor
  // BackHandler ever fires and the field stays "focused" as far as React is
  // concerned: it holds its 86pt height, keeps the photo shrunk and the
  // tray lifted, and only snaps back when Done is finally pressed. (Done
  // works because Keyboard.dismiss() blurs the input itself.) Blurring on
  // the keyboard's own hide event makes Back do exactly what Done does.
  //
  // keyboardWillHide, not keyboardDidHide: the "did" event only lands once
  // the keyboard has finished sliding away, which would collapse the field
  // a beat after the photo and tray have already moved. Will-hide is the
  // same event platform/useKeyboardHeight.ts drives the stage from, so all
  // three animate as one motion — see that file's header for the fuller
  // version of this argument.
  useEffect(() => {
    if (Platform.OS !== 'android' || !focused) return;
    const sub = KeyboardEvents.addListener('keyboardWillHide', () => {
      inputRef.current?.blur();
    });
    return () => sub.remove();
  }, [focused]);

  const rotating = !focused && value.length === 0 && !reduceMotion;

  useEffect(() => {
    if (!rotating) return;
    const id = setInterval(() => {
      setPlaceholderIndex((i) => (i + 1) % PLACEHOLDERS.length);
    }, duration.placeholderRotate);
    return () => clearInterval(id);
  }, [rotating]);

  const containerStyle = useAnimatedStyle(() => ({
    height: interpolate(focusProgress.value, [0, 1], [COLLAPSED_HEIGHT, EXPANDED_HEIGHT]),
  }));

  const focusRingStyle = useAnimatedStyle(() => ({ opacity: focusProgress.value }));

  // The input is sized explicitly instead of being stretched by the row,
  // because a `multiline` TextInput given more room than one line will
  // happily WRAP into it: collapsed, the row's 36pt of content box fits one
  // 26pt line plus 10pt of a second one, which is why the Android capture
  // shows the top half of the placeholder's "beach" sitting under its first
  // line. Pinning the collapsed height to exactly one LINE_BOX means the
  // overflowing line is cut off whole rather than half-shown; `alignSelf:
  // 'center'` (in `input` below) then re-centres that single line in the
  // 36pt the row still has. Expanded it grows to the full content box, so
  // the focused field behaves exactly as it did.
  const inputStyle = useAnimatedStyle(() => ({
    height: interpolate(focusProgress.value, [0, 1], [LINE_BOX, EXPANDED_INPUT_HEIGHT]),
    // Moves the BOX, not the text inside it: collapsed, the single line is
    // drawn low within its own wrap (see IOS_LEADING_SHIFT), so the wrap
    // comes up by the same amount for the glyphs to land on the field's
    // centre line. It unwinds to 0 as the field expands — once the wrap
    // fills the row's whole content box there is no slack left to shift
    // into, and a growing multi-line block is top-aligned by design.
    transform: [
      { translateY: -IOS_LEADING_SHIFT * (1 - focusProgress.value) },
    ],
  }));

  const handleFocus = () => {
    setFocused(true);
    focusProgress.value = withTiming(1, { duration: duration.photoShrink, easing: curve.emphasized });
    onFocus?.();
  };

  const handleBlur = () => {
    setFocused(false);
    focusProgress.value = withTiming(0, { duration: duration.photoShrink, easing: curve.emphasized });
    onBlur?.();
  };

  return (
    <Animated.View style={[styles.container, containerStyle, style]}>
      {/* The ember focus glow — pure ornament, and it duplicates state the
          screen reader already conveys by focusing the field. */}
      <Animated.View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        pointerEvents="none"
        style={[styles.focusRing, focusRingStyle]}
      />
      <View style={styles.row}>
        <Animated.View style={[styles.inputWrap, inputStyle]}>
          <TextInput
            ref={inputRef}
            accessibilityLabel={accessibilityLabel ?? 'Describe the edit you want'}
            accessibilityHint={
              accessibilityHint ?? 'Type what to change in the photo, then activate Generate edit'
            }
            value={value}
            onChangeText={onChangeText}
            onFocus={handleFocus}
            onBlur={handleBlur}
            multiline
            placeholder={PLACEHOLDERS[placeholderIndex]}
            placeholderTextColor={colors.bonePlaceholder}
            maxFontSizeMultiplier={1.2}
            style={[type.input, styles.input]}
          />
        </Animated.View>
        {onSubmit && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={submitAccessibilityLabel ?? 'Generate edit'}
            accessibilityHint={submitAccessibilityHint}
            hitSlop={6}
            onPress={onSubmit}
            style={[styles.sendButton, submitEnabled ? styles.sendEnabled : styles.sendDisabled]}
          >
            <SparkleIcon size={15} color={submitEnabled ? colors.emberInk : colors.boneDisabled} />
          </Pressable>
        )}
      </View>
    </Animated.View>
  );
});

const SEND_BUTTON_SIZE = 36;
// Exactly enough that the button fits without overflowing at the field's
// COLLAPSED (not focused) height — see `row`'s own comment below.
const ROW_VERTICAL_PADDING = (COLLAPSED_HEIGHT - SEND_BUTTON_SIZE) / 2;
// The row's whole content box once focused — i.e. the input is free to use
// every point the grown field has, which at LINE_BOX 26 is two full lines.
const EXPANDED_INPUT_HEIGHT = EXPANDED_HEIGHT - ROW_VERTICAL_PADDING * 2;

const styles = StyleSheet.create({
  container: {
    borderRadius: radii.input,
    backgroundColor: colors.fieldFill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    overflow: 'hidden',
  },
  focusRing: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: radii.input,
    borderWidth: 1,
    borderColor: colors.emberBorder,
    boxShadow: '0px 0px 0px 3px rgba(194,90,46,0.13)',
  } as ViewStyle,
  row: {
    flex: 1,
    flexDirection: 'row',
    // Deliberately NOT `alignItems: 'flex-end'` here, even though the send
    // button is meant to sit at the bottom edge when the field grows tall —
    // in a row, `alignItems` controls the CROSS axis (height) of every
    // child, and `flex: 1` only ever governs a row-child's WIDTH (its main
    // axis), never its height. Setting flex-end here stopped the TextInput
    // from being stretched to the row's own height at all: it fell back to
    // sizing itself from its own content/placeholder measurement instead —
    // which is how a two-line placeholder produced a field visibly taller
    // than EXPANDED_HEIGHT, with everything crammed against the bottom and
    // empty space above it. Leaving this at the default `stretch` is what
    // makes the TextInput's `flex: 1` actually fill the container's own
    // animated height (and lets a real multi-line value that's since
    // collapsed back down scroll internally instead of overflowing); the
    // send button gets its OWN `alignSelf: 'center'` below instead, which
    // affects only that one child — see that style's own comment for why
    // centered, not bottom-pinned.
    gap: 8,
    paddingLeft: 14,
    paddingRight: 8,
    // Derived from COLLAPSED_HEIGHT and SEND_BUTTON_SIZE, not a flat 8 — at
    // the field's COLLAPSED height a padding any bigger than this leaves
    // less than SEND_BUTTON_SIZE of vertical room for the send button: the
    // 36pt button no longer fits inside the 48 - 2*padding it's centered
    // in, and overflows the container's own `overflow: hidden` bounds.
    paddingVertical: ROW_VERTICAL_PADDING,
  },
  // Width comes from the row (flex: 1); HEIGHT is animated (see inputStyle),
  // so this is centred rather than stretched — at the collapsed height that
  // is what puts the field's one visible line in the middle of the 48pt bar
  // instead of against its top. `overflow: 'hidden'` is what turns a second
  // wrapped line from half-visible into not-visible: the TextInput inside
  // still lays that line out, this just refuses to show any part of it.
  inputWrap: {
    flex: 1,
    alignSelf: 'center',
    overflow: 'hidden',
  },
  input: {
    flex: 1,
    color: colors.bone,
    textAlignVertical: 'top',
    // See LINE_BOX. Both of these are already what type.input resolves to
    // (its `base` sets includeFontPadding: false) — restated at the layer
    // that actually wins so the Android ascender clipping cannot come back
    // through a change two files away.
    includeFontPadding: false,
    lineHeight: LINE_BOX,
    // RN's Android TextInput inherits padding from the default EditText
    // background; without this the text sits a few points low inside a box
    // that is now exactly one line tall.
    padding: 0,
  },
  sendButton: {
    width: SEND_BUTTON_SIZE,
    height: SEND_BUTTON_SIZE,
    borderRadius: radii.card, // 12
    alignItems: 'center',
    justifyContent: 'center',
    // `center`, not `flex-end` — checked against the design handoff's own
    // reference markup (Edit Flow.dc.html), whose field row is
    // `align-items:center`, not flex-end. flex-end reads as "pinned to the
    // bottom" only when the field is at its COLLAPSED height, where content
    // height (36px) already equals the button's own size and there's no
    // slack to show either way. The moment the field grows for a second
    // line — which happens on FOCUS ALONE, before any actual wrapping, since
    // the 48->86 grow is focus-driven, not content-driven — flex-end put
    // ALL of that slack above the button and none below it: on a real
    // device this measured as a 41pt gap above the button against a 5pt gap
    // below, i.e. a button that reads as randomly placed rather than
    // anchored to anything. Centering splits that slack evenly regardless
    // of how tall the field currently is, which is what actually looks
    // "aligned" at every height, not only the collapsed one.
    alignSelf: 'center',
  },
  sendEnabled: {
    backgroundColor: colors.ember,
  },
  sendDisabled: {
    backgroundColor: colors.fillDark08,
  },
});
