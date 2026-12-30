// mobile/src/design/profile/SettingsList.tsx
//
// Design/design_handoff_profile's grouped rows: a mono label ("PLAN",
// "SETTINGS", "DETAILS"), then a cream card (radius 20, the soft warm shadow)
// of 58pt rows separated by a hairline. A row may carry a 32pt tinted icon
// tile, a value at ink .45, and a chevron when it goes somewhere.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { IconProps } from '../icons/Icon';
import { ChevronDisclosureIcon } from '../icons/chevronDisclosure';
import { P, PT } from './tokens';

export function SettingsGroup({ label, children }: { label?: string; children: React.ReactNode }) {
  const rows = React.Children.toArray(children).filter(Boolean);
  return (
    <View>
      {label ? (
        <Text maxFontSizeMultiplier={1.2} style={[PT.mono, styles.label]}>
          {label}
        </Text>
      ) : null}
      <View style={styles.card}>
        {rows.map((row, i) => (
          <View key={i} style={i > 0 ? styles.divider : null}>
            {row}
          </View>
        ))}
      </View>
    </View>
  );
}

interface SettingsRowProps {
  label: string;
  value?: string;
  icon?: React.ComponentType<IconProps>;
  tile?: { bg: string; ink: string };
  onPress?: () => void;
  /** Defaults to on whenever the row is pressable. */
  chevron?: boolean;
  accessibilityHint?: string;
  /** `Email` on the Account card: a value that can be long, shown whole. */
  valueShrinks?: boolean;
}

export function SettingsRow({
  label,
  value,
  icon: Icon,
  tile,
  onPress,
  chevron = onPress !== undefined,
  accessibilityHint,
  valueShrinks = false,
}: SettingsRowProps) {
  const content = (
    <>
      {Icon && tile ? (
        <View style={[styles.tile, { backgroundColor: tile.bg }]}>
          <Icon size={17} color={tile.ink} strokeWidth={1.7} />
        </View>
      ) : null}
      <Text maxFontSizeMultiplier={1.2} style={[PT.row, styles.rowLabel]} numberOfLines={1}>
        {label}
      </Text>
      {value ? (
        <Text
          maxFontSizeMultiplier={1.2}
          numberOfLines={1}
          ellipsizeMode="middle"
          style={[PT.rowValue, styles.value, valueShrinks && styles.valueShrinks]}
        >
          {value}
        </Text>
      ) : null}
      {chevron ? <ChevronDisclosureIcon size={12} strokeWidth={1.8} color={P.ink35} /> : null}
    </>
  );

  if (!onPress) {
    return (
      <View
        accessible
        accessibilityLabel={value ? `${label}, ${value}` : label}
        style={[styles.row, !Icon && styles.rowPlain]}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      style={({ pressed }) => [styles.row, !Icon && styles.rowPlain, pressed && styles.pressed]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  label: { color: P.ink45, paddingHorizontal: 6, paddingBottom: 10 },
  card: {
    borderRadius: 20,
    backgroundColor: P.card,
    boxShadow: P.cardShadow,
    overflow: 'hidden',
  },
  divider: { borderTopWidth: 1, borderTopColor: P.hairline },
  row: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
  },
  rowPlain: { paddingHorizontal: 16 },
  tile: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, color: P.ink },
  value: { color: P.ink45, maxWidth: '55%' },
  valueShrinks: { maxWidth: '70%' },
  pressed: { backgroundColor: 'rgba(26,24,21,0.035)' },
});
