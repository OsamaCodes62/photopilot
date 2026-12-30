// mobile/src/features/template-editor/Attachments.tsx
//
// The guided editor's attachment stack and tray (Design/
// design_handoff_template_upload_flow 1e, 1i). The stack is every image the
// current prompt uses, fanned: one thumb alone, two or more as a front thumb
// with the next one tucked behind it at +11pt and 8 degrees, and a count
// badge. Tapping it opens the tray, which lays them out with their labels
// and a − badge each; − removes the image, and its tag in the sentence
// becomes "Upload image".
import React from 'react';
import { Pressable, StyleSheet, View, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { bone, colors, radii, white } from '../../design';
import { AppText } from '../../design/components/AppText';
import { PlusIcon } from '../../design/icons/plus';
import type { Attachment } from '../../domain/templateEditor';

export interface StackItem {
  slot: number;
  label: string;
  attachment: Attachment;
}

const PANEL = '#151413';
const THUMB = 32;

interface AttachmentStackProps {
  items: StackItem[];
  trayOpen: boolean;
  onToggle: () => void;
  /** The + tile, or null to leave it out — domain/templateEditor.ts
   *  `addTile` decides. `fill` puts back an image the sentence needs;
   *  `extra` attaches another. */
  add: { kind: 'fill'; label: string } | { kind: 'extra'; enabled: boolean } | null;
  onAdd: () => void;
}

export function AttachmentStack({ items, trayOpen, onToggle, add, onAdd }: AttachmentStackProps) {
  const canAdd = add !== null && (add.kind === 'fill' || add.enabled);
  const front = items[0];
  const back = items[1];
  return (
    <View style={styles.stackRow}>
      {front ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${items.length} attached ${items.length === 1 ? 'image' : 'images'}`}
          accessibilityHint={trayOpen ? 'Closes the attachments' : 'Shows the attached images so you can remove one'}
          accessibilityState={{ expanded: trayOpen }}
          hitSlop={6}
          onPress={onToggle}
          style={{ width: back ? THUMB + 14 : THUMB, height: 36 }}
        >
          {back ? (
            <View style={[styles.stackThumb, styles.stackBack]}>
              <Image source={{ uri: back.attachment.thumbUri ?? back.attachment.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
            </View>
          ) : null}
          <View style={[styles.stackThumb, trayOpen && styles.stackThumbOpen]}>
            <Image source={{ uri: front.attachment.thumbUri ?? front.attachment.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
          </View>
          {items.length > 1 ? (
            <View style={styles.countBadge}>
              <AppText variant="slotTag" color={colors.emberInk} style={styles.countText}>
                {String(items.length)}
              </AppText>
            </View>
          ) : null}
        </Pressable>
      ) : null}
      {add ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={add.kind === 'fill' ? `Add ${add.label}` : 'Add another image'}
          accessibilityHint={
            add.kind === 'fill'
              ? 'Puts back an image this prompt needs'
              : canAdd
                ? 'Attaches another photo to this edit'
                : 'Three images is the most one edit can use'
          }
          accessibilityState={{ disabled: !canAdd }}
          disabled={!canAdd}
          hitSlop={7}
          onPress={onAdd}
          style={[styles.addTile, !canAdd && styles.disabled]}
        >
          <PlusIcon size={13} strokeWidth={1.8} color={bone(0.75)} />
        </Pressable>
      ) : null}
    </View>
  );
}

interface AttachmentTrayProps {
  items: StackItem[];
  onRemove: (slot: number) => void;
  onClose: () => void;
  lockedSlots?: number[];
}

export function AttachmentTray({ items, onRemove, onClose, lockedSlots = [] }: AttachmentTrayProps) {
  return (
    <View style={styles.tray}>
      {items.map((item) => (
        <View key={item.slot} style={styles.trayItem}>
          <View style={styles.trayThumb}>
            <Image source={{ uri: item.attachment.thumbUri ?? item.attachment.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
          </View>
          <AppText variant="slotTag" color={bone(0.6)} style={styles.trayLabel}>
            {item.label.toUpperCase()}
          </AppText>
          {lockedSlots.includes(item.slot) ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.label}`}
            accessibilityHint="Takes this image out of the edit. Its spot in the prompt asks for a new one."
            onPress={() => onRemove(item.slot)}
            style={styles.removeHit}
          >
            <View style={styles.removeBadge}>
              <View style={styles.removeBar} />
            </View>
          </Pressable>
          )}
        </View>
      ))}
      <View style={styles.traySpacer} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close attachments"
        hitSlop={8}
        onPress={onClose}
        style={({ pressed }) => [styles.close, pressed && styles.pressed]}
      >
        <AppText variant="link" color={bone(0.6)}>
          Close ⌄
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  stackRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stackThumb: {
    position: 'absolute',
    left: 0,
    top: 2,
    width: THUMB,
    height: THUMB,
    borderRadius: radii.sm,
    borderWidth: 1.5,
    borderColor: PANEL,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
    boxShadow: '0px 2px 6px rgba(0,0,0,0.35)',
  } as ViewStyle,
  stackBack: { left: 11, transform: [{ rotate: '8deg' }] },
  stackThumbOpen: { borderColor: '#D4703E' },
  countBadge: {
    position: 'absolute',
    top: -4,
    right: -6,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.ember,
    borderWidth: 1.5,
    borderColor: PANEL,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countText: { letterSpacing: 0 },
  addTile: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: white(0.22),
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: { opacity: 0.35 },
  tray: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14,
    paddingTop: 14,
    paddingHorizontal: 12,
    paddingBottom: 10,
    borderRadius: radii.project,
    backgroundColor: white(0.04),
    borderWidth: 1,
    borderColor: white(0.08),
  },
  trayItem: { alignItems: 'center', gap: 7 },
  trayThumb: {
    width: 56,
    height: 56,
    borderRadius: radii.tile,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  trayLabel: { letterSpacing: 0.95 },
  removeHit: {
    position: 'absolute',
    top: -12,
    right: -12,
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeBadge: {
    width: 22,
    height: 22,
    borderRadius: radii.pill,
    backgroundColor: colors.photoBox,
    borderWidth: 1,
    borderColor: white(0.22),
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeBar: { width: 9, height: 1.8, borderRadius: 2, backgroundColor: colors.bone },
  traySpacer: { flex: 1 },
  close: { height: 30, justifyContent: 'center', paddingHorizontal: 4 },
  pressed: { opacity: 0.6 },
});
