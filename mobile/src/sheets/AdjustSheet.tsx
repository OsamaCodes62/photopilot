// mobile/src/sheets/AdjustSheet.tsx
//
// Step 22. 336px, no scrim (sheets/types.ts's sheetShowsScrim), the photo
// insets instead — this component only draws its own content; the sheet
// chrome and the stage inset are BottomSheet.tsx and PhotoStage.tsx's jobs.
//
// Header: Reset / Adjust / Done. Reset dims to bone-30 and stops doing
// anything once nothing is changed (domain/selectors.ts's
// adjustmentsAreNeutral) — and it also zeroes rotation, which the design
// handoff README never mentions but the prototype's own reset handler does.
//
// The design's own touch-target list mentions "the slider's RESET". There
// is no such button in the handoff — the handler exists but is never bound
// to anything. Implemented here as double-tapping the big value (the
// natural gesture for "reset just this one"), rather than dropped.
//
// Crop no longer opens anything in this sheet: it hands off to
// imaging/CropScreen.tsx, a full-screen mode, because choosing which PART of
// the photo a 1:1 frame sits over means aiming at the photo, and there is
// nowhere near enough photo visible above a 336px sheet to aim at. What is
// left here is the button and its "changed" dot. Rotate and Flip still open
// their pickers in the slot Crop's ratio list used to share.
//
// Rotate and Flip both used to be single-tap actions (Rotate always turning
// 90° the same way, Flip only ever mirroring horizontally); both now open a
// picker instead. RotatePicker offers Left/Right as two momentary actions
// (there's no fixed list of "the" rotations to select from — the user just
// keeps nudging the stage a quarter-turn at a time, same as Flip's toggles
// staying open for repeated taps), FlipAxisPicker offers Horizontal and
// Vertical as independent toggles (both can be on at once — Geometry.flipH
// and .flipV are separate fields) — so the user chooses directly instead of
// stepping through options blind. All three transforms write straight into
// the same Geometry struct via EditorScreen.tsx's setGeometry. Only one
// picker is open at a time — see `openPicker` below.
import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS } from 'react-native-reanimated';
import { colors, radii, touch } from '../design';
import { AppText } from '../design/components/AppText';
import { TextButton } from '../design/components/TextButton';
import { AnimatedSignedValue } from '../design/components/AnimatedSignedValue';
import { ValueSlider } from '../design/components/ValueSlider';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { CropIcon } from '../design/icons/crop';
import { RotateIcon } from '../design/icons/rotate';
import { FlipIcon } from '../design/icons/flip';
import type { AdjustmentSharedValues } from '../imaging/adjustFilter';
import { adjustmentsAreNeutral } from '../domain/selectors';
import type { Adjustments, Geometry } from '../domain/types';

interface ParamConfig {
  key: keyof Adjustments;
  label: string;
  min: number;
  max: number;
}

const PARAMS: ParamConfig[] = [
  { key: 'brightness', label: 'Brightness', min: -100, max: 100 },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100 },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100 },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100 },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100 },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100 },
  { key: 'warmth', label: 'Warmth', min: -100, max: 100 },
  { key: 'tint', label: 'Tint', min: -100, max: 100 },
  { key: 'sharpness', label: 'Sharpness', min: 0, max: 100 },
];

export type FlipAxis = 'horizontal' | 'vertical';
/** Where the sheet opens: a parameter's slider, or the Rotate/Flip picker.
 *  The editor's tool row (features/editor-tools/EditTools.tsx) opens the
 *  sheet straight on the tool that was tapped. */
export type AdjustTool = keyof Adjustments | 'rotate' | 'flip';
export type RotateDirection = 'left' | 'right';

interface AdjustSheetProps {
  adjustments: Adjustments;
  /** The same nine SharedValues that drive the photo's colour matrix
   *  (imaging/adjustFilter.ts). Handed to the slider so a drag writes the
   *  value on the UI thread and the photo, the knob and the readout above
   *  it all move off one source with no render in between — see
   *  ValueSlider's header for what this replaced. */
  adjustValues: AdjustmentSharedValues;
  rotate: Geometry['rotate'];
  flipH: boolean;
  flipV: boolean;
  /** Whether a crop is in force — drives the Crop button's "changed" dot and
   *  Reset's own enabled state. A boolean, not a preset key: since
   *  imaging/CropScreen.tsx any rect at all can be stored, and "which named
   *  ratio produced this" is no longer a question this sheet can answer or
   *  needs to. */
  cropped: boolean;
  /** Called ONCE per gesture, at the end — not per touch sample. */
  onAdjustmentChange: (key: keyof Adjustments, value: number) => void;
  onReset: () => void;
  onDone: () => void;
  onRotate: (direction: RotateDirection) => void;
  onFlipToggle: (axis: FlipAxis) => void;
  /** Crop is the one transform with nowhere near enough room in a 336px
   *  sheet: choosing WHICH part of the photo means aiming at the photo, so
   *  it hands off to a full-screen mode instead of opening a picker here. */
  onOpenCrop: () => void;
  /** Read once, on mount. Defaults to Brightness. */
  initialTool?: AdjustTool;
}

function formatValue(value: number): string {
  return value > 0 ? `+${value}` : `${value}`;
}

export function AdjustSheet({
  adjustments,
  adjustValues,
  rotate,
  flipH,
  flipV,
  cropped,
  onAdjustmentChange,
  onReset,
  onDone,
  onRotate,
  onFlipToggle,
  onOpenCrop,
  initialTool = 'brightness',
}: AdjustSheetProps) {
  const pickerTool = initialTool === 'rotate' || initialTool === 'flip';
  const [selected, setSelected] = useState<keyof Adjustments>(pickerTool ? 'brightness' : initialTool);
  // Which transform-row button opened its picker in place of the slider/tabs
  // area below — only one at a time, since there's room for exactly one.
  const [openPicker, setOpenPicker] = useState<'rotate' | 'flip' | null>(pickerTool ? initialTool : null);
  // Opened on a parameter far down the list (Warmth, say), its tab would sit
  // off-screen to the right; scroll it into view once, on its first layout.
  const tabsRef = useRef<ScrollView>(null);
  const scrolledToInitial = useRef(false);

  const param = PARAMS.find((p) => p.key === selected)!;
  const value = adjustments[selected];
  const live = adjustValues[selected];
  const isNeutral = adjustmentsAreNeutral(adjustments, rotate, flipH, cropped, flipV);

  const handleResetParam = () => {
    onAdjustmentChange(selected, 0);
  };

  // Shared by all three pickers' back buttons (see PickerHeader below) —
  // same action the transform-row button itself performs on a second tap,
  // just discoverable without knowing that toggle exists.
  const closePicker = () => setOpenPicker(null);

  const resetParam = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      runOnJS(handleResetParam)();
    });

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <TextButton
          label="Reset"
          accessibilityLabel="Reset all adjustments"
          accessibilityHint="Returns every slider, the rotation, the flip and the crop to their original values"
          accessibilityState={{ disabled: isNeutral }}
          onPress={() => {
            setOpenPicker(null);
            onReset();
          }}
          color={isNeutral ? colors.boneDim : colors.bone}
        />
        <AppText variant="trayTitle" color={colors.bone} accessibilityRole="header">
          Adjust
        </AppText>
        <TextButton
          label="Done"
          accessibilityLabel="Done adjusting"
          accessibilityHint="Closes the adjust panel and keeps your changes"
          onPress={onDone}
          color={colors.ember}
        />
      </View>

      {openPicker === 'rotate' ? (
        <RotatePicker onRotate={onRotate} onBack={closePicker} />
      ) : openPicker === 'flip' ? (
        <FlipAxisPicker flipH={flipH} flipV={flipV} onToggle={onFlipToggle} onBack={closePicker} />
      ) : (
        <>
          <GestureDetector gesture={resetParam}>
            <View
              // Double-tapping this readout resets just this one parameter (see
              // this file's header — it's the only binding that gesture has).
              // A screen reader cannot produce a two-tap gesture, so the same
              // handler is offered as an explicit activate action; it calls
              // handleResetParam, exactly what the gesture calls.
              accessible
              accessibilityRole="button"
              accessibilityLabel={`${param.label}, ${formatValue(value)}`}
              accessibilityHint="Resets this one adjustment to zero"
              accessibilityActions={[{ name: 'activate', label: `Reset ${param.label}` }]}
              onAccessibilityAction={handleResetParam}
              style={styles.valueBlock}
            >
              <AnimatedSignedValue
                // Remounted when the tab changes, so the new parameter's
                // value is right on its first frame — `defaultValue` seeds
                // an uncontrolled TextInput once and only once. Within one
                // parameter nothing remounts and the animated prop carries
                // every change.
                key={selected}
                testID="adjust-value"
                value={live}
                initial={value}
                color={colors.bone}
                zeroColor={colors.boneZero}
              />
              <AppText variant="adjustParam" color={colors.boneSecondary}>
                {param.label}
              </AppText>
            </View>
          </GestureDetector>

          <View style={styles.sliderRow}>
            <ValueSlider
              label={param.label}
              valueText={formatValue(value)}
              accessibilityHint={`Swipe up or down to change ${param.label.toLowerCase()}`}
              value={value}
              min={param.min}
              max={param.max}
              liveValue={live}
              // Both point at the same commit. With `liveValue` set,
              // ValueSlider calls only `onChangeEnd` during a drag; `onChange`
              // remains its required entry point and is what the
              // screen-reader increment path would use.
              onChange={(v) => onAdjustmentChange(selected, v)}
              onChangeEnd={(v) => onAdjustmentChange(selected, v)}
            />
          </View>

          <ScrollView
            ref={tabsRef}
            horizontal
            showsHorizontalScrollIndicator={false}
            accessibilityRole="tablist"
            style={styles.tabs}
            contentContainerStyle={styles.tabsContent}
          >
            {PARAMS.map((p) => {
              const isSelected = p.key === selected;
              const isChanged = adjustments[p.key] !== 0;
              return (
                <Pressable
                  key={p.key}
                  accessibilityRole="tab"
                  // The ember dot is the only visual marker of "this one has
                  // been changed" — without it in the name, a screen-reader
                  // user cannot tell an edited parameter from an untouched one.
                  accessibilityLabel={isChanged ? `${p.label}, changed` : p.label}
                  accessibilityHint={`Shows the ${p.label.toLowerCase()} slider`}
                  accessibilityState={{ selected: isSelected }}
                  style={styles.tab}
                  onLayout={
                    p.key === initialTool && !scrolledToInitial.current
                      ? (e) => {
                          scrolledToInitial.current = true;
                          tabsRef.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - 24), animated: false });
                        }
                      : undefined
                  }
                  onPress={() => setSelected(p.key)}
                >
                  <AppText variant={isSelected ? 'rowSemi' : 'row'} color={isSelected ? colors.bone : colors.boneSecondary}>
                    {p.label}
                  </AppText>
                  {(isSelected || isChanged) && (
                    <View
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                      style={[styles.dot, !isSelected && isChanged && styles.dotDim]}
                    />
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        </>
      )}

      <View style={styles.transformRow}>
        <TransformButton
          icon={<CropIcon size={17} />}
          label="Crop"
          accessibilityHint="Opens the crop view, where you choose the shape and which part of the photo it frames"
          onPress={onOpenCrop}
          changed={cropped}
        />
        <TransformButton
          icon={<RotateIcon size={17} />}
          label="Rotate"
          accessibilityHint={
            openPicker === 'rotate' ? 'Closes the rotate picker' : 'Opens options to rotate the photo left or right'
          }
          onPress={() => setOpenPicker((open) => (open === 'rotate' ? null : 'rotate'))}
          active={openPicker === 'rotate'}
          changed={rotate !== 0}
        />
        <TransformButton
          icon={<FlipIcon size={17} />}
          label="Flip"
          accessibilityHint={
            openPicker === 'flip'
              ? 'Closes the flip picker'
              : 'Opens options to flip the photo horizontally, vertically, or both'
          }
          onPress={() => setOpenPicker((open) => (open === 'flip' ? null : 'flip'))}
          active={openPicker === 'flip'}
          changed={flipH || flipV}
        />
      </View>
    </View>
  );
}

function TransformButton({
  icon,
  label,
  onPress,
  active,
  changed,
  accessibilityLabel,
  accessibilityHint,
}: {
  icon: React.ReactNode;
  label: string;
  onPress: () => void;
  active?: boolean;
  /** Has a non-default value applied (a real crop ratio, a non-zero
   *  rotation, a flip axis on) — independent of whether its picker is open
   *  right now. Same dual-purpose dot as the Brightness/Contrast/… tabs
   *  above: dimmed when it's only this, full ember when this button is
   *  also the open one. */
  changed?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      // The dot is the only visual marker of "changed" — without it in the
      // name, a screen-reader user cannot tell an applied crop/rotate/flip
      // from an untouched one (matching the tabs' own accessibilityLabel).
      accessibilityLabel={accessibilityLabel ?? (changed ? `${label}, changed` : label)}
      accessibilityHint={accessibilityHint}
      // `active` is drawn as an ember label colour and nothing else — the
      // only cue that THIS is the picker currently open below (exactly one
      // of Crop/Rotate/Flip at a time, tracked by openPicker; none of them
      // once it's closed again). Deliberately not "has a non-default value"
      // — an applied-but-closed crop/rotate/flip used to stay ember too,
      // which could leave more than one button lit at once and read as
      // "these are all selected" when only one picker was actually open.
      // That cue still exists, just demoted to the dot below (`changed`).
      accessibilityState={{ selected: !!active }}
      style={styles.transformBtn}
      onPress={onPress}
    >
      {icon}
      <AppText variant="fine" color={active ? colors.ember : colors.boneSecondary}>
        {label}
      </AppText>
      {(active || changed) && (
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          // dot's own marginTop is for the tabs row above, which has no
          // `gap` of its own to space label from dot — transformBtn already
          // does via `gap`, so zero it here rather than stacking both.
          style={[styles.dot, styles.transformDot, !active && changed && styles.dotDim]}
        />
      )}
    </Pressable>
  );
}

/** Heads every picker (Crop ratio / Rotate / Flip): a back chevron, the
 *  picker's own name centered, and an invisible spacer the same size as the
 *  chevron so centering the label doesn't need the two sides to happen to
 *  match width. `onBack` is always AdjustSheet's `closePicker` — the same
 *  thing a second tap on the Crop/Rotate/Flip button itself does, just
 *  discoverable without already knowing that toggle exists. */
function PickerHeader({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <View style={styles.pickerHeaderRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Back to adjust"
        accessibilityHint="Closes this picker and returns to the brightness and color sliders"
        hitSlop={12}
        onPress={onBack}
        style={styles.pickerBackBtn}
      >
        <ChevronBackIcon size={12} color={colors.boneSecondary} />
      </Pressable>
      <AppText variant="sectionLabel" color={colors.boneSecondary} style={styles.pickerLabel}>
        {label}
      </AppText>
      <View style={styles.pickerBackBtn} />
    </View>
  );
}

/** Replaces the slider/tabs area while open (see AdjustSheet's `openPicker`
 *  state) — same footprint, so the sheet never needs to resize. Every ratio
 *  from domain/cropPresets.ts is listed at once; picking one applies it and
 *  the picker stays open (matching Rotate's and Flip's — the user is likely
 *  to want to try another ratio right after), a single-select list
 *  (accessibilityRole="radio") since exactly one ratio is ever active. No
 *  freeform option — fixed ratios only, per product decision (see
 *  cropPresets.ts's own header note). */
/** The slot Crop's own ratio picker used to share, mutually exclusive with it (AdjustSheet's
 *  `openPicker`). Unlike Crop's fixed ratio list or Flip's two on/off axes,
 *  there's no set of states to reflect back here — Geometry.rotate is just
 *  wherever repeated quarter-turns have left it — so Left/Right are two
 *  plain action buttons (accessibilityRole="button"), not a radio group or
 *  checkboxes. Pressing one does NOT close the picker, matching
 *  FlipAxisPicker: nudging the same direction more than once in a row (e.g.
 *  two rights to get to 180°) is the common case.
 *
 *  Icon stacked ABOVE the label, not beside it — the transform row right
 *  below (Crop/Rotate/Flip) is the house style for pairing an icon with a
 *  short label, and it stacks; putting RotateIcon inline with the text
 *  instead (an earlier version of this picker did) fought that, since
 *  AppText's line box doesn't center its glyphs the way a same-height SVG
 *  centers its own artwork — the icon visibly floated above the text
 *  instead of sitting level with it. Stacking sidesteps that entirely (each
 *  piece only needs to be horizontally centered) and keeps every icon+label
 *  pairing in this sheet reading the same way. Rotate right reuses
 *  RotateIcon as drawn (it's already a clockwise arrow); Rotate left mirrors
 *  it with a plain scaleX flip rather than adding a second glyph file. */
function RotatePicker({
  onRotate,
  onBack,
}: {
  onRotate: (direction: RotateDirection) => void;
  onBack: () => void;
}) {
  return (
    <View style={styles.pickerContainer}>
      <PickerHeader label="Rotate" onBack={onBack} />
      <View style={styles.pickerRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Rotate left"
          accessibilityHint="Rotates the photo 90 degrees counterclockwise"
          style={styles.rotateChip}
          onPress={() => onRotate('left')}
        >
          <View style={styles.rotateLeftIcon}>
            <RotateIcon size={17} color={colors.bone} />
          </View>
          <AppText variant="chip" color={colors.bone}>
            Rotate left
          </AppText>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Rotate right"
          accessibilityHint="Rotates the photo 90 degrees clockwise"
          style={styles.rotateChip}
          onPress={() => onRotate('right')}
        >
          <RotateIcon size={17} color={colors.bone} />
          <AppText variant="chip" color={colors.bone}>
            Rotate right
          </AppText>
        </Pressable>
      </View>
    </View>
  );
}

/** The slot Crop's own ratio picker used to share, mutually exclusive with it (AdjustSheet's
 *  `openPicker`). Horizontal and vertical are independent Geometry fields
 *  (flipH/flipV) and can both be on at once, so each chip is its own
 *  checkbox-style toggle (accessibilityRole="checkbox") rather than a
 *  single-select list — picking one does NOT close the picker, since the
 *  user may want to toggle the other axis too; tapping the Flip button
 *  again (or Reset) closes it, matching Crop's own re-tap-to-close. */
function FlipAxisPicker({
  flipH,
  flipV,
  onToggle,
  onBack,
}: {
  flipH: boolean;
  flipV: boolean;
  onToggle: (axis: FlipAxis) => void;
  onBack: () => void;
}) {
  const AXES: { axis: FlipAxis; label: string; on: boolean }[] = [
    { axis: 'horizontal', label: 'Horizontal', on: flipH },
    { axis: 'vertical', label: 'Vertical', on: flipV },
  ];
  return (
    <View style={styles.pickerContainer}>
      <PickerHeader label="Flip" onBack={onBack} />
      <View style={styles.pickerRow}>
        {AXES.map(({ axis, label, on }) => (
          <Pressable
            key={axis}
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked: on }}
            style={[styles.chip, on && styles.chipSelected]}
            onPress={() => onToggle(axis)}
          >
            <AppText variant="chip" color={on ? colors.ember : colors.bone}>
              {label}
            </AppText>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  valueBlock: {
    alignItems: 'center',
    marginTop: 12,
  },
  sliderRow: {
    marginTop: 8,
  },
  tabs: {
    marginTop: 4,
  },
  tabsContent: {
    gap: 24,
    paddingVertical: 4,
  },
  tab: {
    alignItems: 'center',
    minHeight: 44,
    justifyContent: 'center',
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.ember,
    marginTop: 4,
  },
  dotDim: {
    opacity: 0.4,
  },
  transformRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginTop: 12,
    marginBottom: 12,
  },
  transformBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    borderRadius: radii.sm,
  },
  transformDot: {
    marginTop: 0,
  },
  // Same vertical footprint as the valueBlock/sliderRow/tabs stack it
  // replaces, so the sheet's fixed 336px height (EditorScreen.tsx) never
  // needs to change for either picker — shared by CropRatioPicker and
  // FlipAxisPicker, which are mutually exclusive (AdjustSheet's openPicker).
  pickerContainer: {
    marginTop: 20,
    justifyContent: 'center',
  },
  pickerHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
  },
  // Same size on both sides of the label — the left one is the tappable
  // back button, the right one a plain spacer — so the label centers on
  // the row's own width rather than needing the two Pressables to happen
  // to measure the same.
  pickerBackBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerLabel: {
    flex: 1,
    textAlign: 'center',
  },
  pickerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
  },
  chip: {
    height: touch.chip,
    paddingHorizontal: 16,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.fillDark,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  chipSelected: {
    backgroundColor: colors.emberEntry,
    borderColor: colors.ember,
  },
  // Same pill fill/border as `chip`, but RotatePicker's buttons carry an
  // icon above the label (Crop's and Flip's chips are text-only), so this
  // is unfixed-height and stacks its children in a centered column instead
  // of centering a single line of text at a fixed 44px.
  rotateChip: {
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: radii.pill,
    alignItems: 'center',
    gap: 4,
    backgroundColor: colors.fillDark,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  // RotateIcon is drawn as a clockwise arrow; mirroring it horizontally
  // turns it counterclockwise for "Rotate left" without a second glyph file.
  rotateLeftIcon: {
    transform: [{ scaleX: -1 }],
  },
});
