// mobile/src/features/editor-tools/EditTools.tsx
//
// The editor's local-edit controls: a Select area pill floating just above
// the prompt tray (SelectAreaButton), and one row of tool icons inside the
// tray above the field (EditTools: Light, Contrast, Color, Warmth, Crop,
// Rotate). Both used to be glass pills ON the photo
// ("Select area" bottom-left, "Adjust image" bottom-right) and the remaining
// tools sat two taps deep in the kebab's Basic adjustments. On a busy or
// light photograph, Android especially (no blur there, only a 55% tint), the
// pills disappeared into the image. Here they sit off the photo, on solid
// fills, where they are always legible.
//
// No entering/exiting layout animations here. The tray goes display:none
// while the Adjust sheet is open, which on Fabric unmounts these views
// natively: an exiting animation then left ghost copies under the sheet,
// and showing the tray again crashed in RCTComponentViewRegistry.
//
// EditorScreen unmounts this while the prompt is focused: once the keyboard
// is up, the field is the only thing on screen that matters.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { colors, radii, touch } from '../../design';
import { AppText } from '../../design/components/AppText';
import { BrightnessIcon } from '../../design/icons/brightness';
import { CloseIcon } from '../../design/icons/close';
import { ContrastIcon } from '../../design/icons/contrast';
import { CropIcon } from '../../design/icons/crop';
import { RotateIcon } from '../../design/icons/rotate';
import { SaturationIcon } from '../../design/icons/saturation';
import { SelectAreaIcon } from '../../design/icons/selectArea';
import { WarmthIcon } from '../../design/icons/warmth';
import type { IconProps } from '../../design/icons/Icon';
import type { AdjustTool } from '../../sheets/AdjustSheet';

export type EditTool = AdjustTool | 'crop';

interface ToolConfig {
  key: EditTool;
  label: string;
  hint: string;
  Icon: React.ComponentType<IconProps>;
}

const TOOLS: ToolConfig[] = [
  {
    key: 'brightness',
    label: 'Light',
    hint: 'Opens the brightness slider',
    Icon: BrightnessIcon,
  },
  {
    key: 'contrast',
    label: 'Contrast',
    hint: 'Opens the contrast slider',
    Icon: ContrastIcon,
  },
  {
    key: 'saturation',
    label: 'Color',
    hint: 'Opens the saturation slider',
    Icon: SaturationIcon,
  },
  {
    key: 'warmth',
    label: 'Warmth',
    hint: 'Opens the warmth slider',
    Icon: WarmthIcon,
  },
  { key: 'crop', label: 'Crop', hint: 'Opens the crop view', Icon: CropIcon },
  {
    key: 'rotate',
    label: 'Rotate',
    hint: 'Opens options to rotate or flip the photo',
    Icon: RotateIcon,
  },
];

interface SelectAreaButtonProps {
  onPress: () => void;
  hasMask: boolean;
  onClearMask: () => void;
}

/** Sits in the gap between the photo and the prompt tray, outside the
 *  tray's panel, left-aligned. */
export function SelectAreaButton({ onPress: onSelectArea, hasMask, onClearMask }: SelectAreaButtonProps) {
  return (
    <View style={styles.areaRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={hasMask ? 'Edit selected area' : 'Select area'}
        accessibilityHint={
          hasMask
            ? 'Opens the brush again to change which part of the photo the edit applies to'
            : 'Opens a brush to paint the part of the photo the edit should apply to'
        }
        accessibilityState={{ selected: hasMask }}
        onPress={onSelectArea}
        style={({ pressed }) => [styles.areaButton, hasMask && styles.areaButtonActive, pressed && styles.pressed]}
      >
        <SelectAreaIcon size={16} color={hasMask ? colors.emberInk : colors.ember} />
        <AppText variant="label" color={colors.bone} numberOfLines={1}>
          {hasMask ? 'Area selected · Edit' : 'Select area'}
        </AppText>
      </Pressable>
      {hasMask && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear selected area"
          accessibilityHint="Removes the painted area so the edit applies to the whole photo"
          onPress={onClearMask}
          style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}
        >
          <CloseIcon size={12} color={colors.bone} strokeWidth={2} />
        </Pressable>
      )}
    </View>
  );
}

interface EditToolsProps {
  onTool: (tool: EditTool) => void;
  /** Which tools already carry a change, for each one's ember dot. */
  changed: Partial<Record<EditTool, boolean>>;
}

export function EditTools({ onTool, changed }: EditToolsProps) {
  return (
    <View>
      <View style={styles.toolRow}>
        {TOOLS.map(({ key, label, hint, Icon }) => {
          const isChanged = changed[key] === true;
          return (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={isChanged ? `${label}, changed` : label}
              accessibilityHint={hint}
              onPress={() => onTool(key)}
              style={({ pressed }) => [styles.tool, pressed && styles.pressed]}
            >
              <View style={styles.toolIcon}>
                <Icon size={20} color={colors.bone} />
                {isChanged && <View style={styles.dot} />}
              </View>
              <AppText variant="tabLabel" color={colors.boneSecondary} numberOfLines={1}>
                {label}
              </AppText>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  areaRow: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    gap: 8,
  },
  areaButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: touch.min,
    paddingHorizontal: 18,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.emberBorder,
    backgroundColor: '#2A1A12',
  },
  areaButtonActive: {
    borderColor: colors.ember,
    backgroundColor: colors.emberChip,
  },
  clearButton: {
    width: touch.min,
    height: touch.min,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  toolRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  tool: {
    flex: 1,
    alignItems: 'center',
    gap: 5,
    minHeight: touch.min,
  },
  toolIcon: {
    width: 42,
    height: 42,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  dot: {
    position: 'absolute',
    top: 3,
    right: 3,
    width: 7,
    height: 7,
    borderRadius: radii.pill,
    backgroundColor: colors.ember,
  },
  pressed: {
    opacity: 0.6,
  },
});
