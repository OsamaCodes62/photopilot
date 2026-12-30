// mobile/src/design/components/QualityToggle.tsx
//
// Frame 1e of `Design/design_handoff_template_upload_flow`: "4K image", a
// compact sparkle + cost, then a 50x22 pill switch whose knob is itself a
// 30x22 pill. Replaces the old "High · 20 credits" label and the native
// Switch — the handoff draws this exact control, and a scaled native Switch
// could not be made to match it (nor to have a layout box the size of what
// it paints, which is what used to push "Done" onto its track).
//
// "4K" is the handoff's copy for `quality: 'high'`, the backend's 4K path
// (backend/app/schemas.py). It is source-aware — up to 4K, never an upscale
// of a small photo (backend/app/services/edits.py image_size_for) — which
// the accessibility hint says in full.
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { bone, colors, white } from '../colors';
import { curve, duration } from '../motion';
import { AppText } from './AppText';
import { SparkleIcon } from '../icons/sparkle';
import { EDIT_CREDIT_COST } from '../../commerce/pricing';

const TRACK = { width: 50, height: 22 };
const KNOB_WIDTH = 30;

interface QualityToggleProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  /** The template editor says "Higher quality" and shows the cost on its
   *  send button instead (Design/design_handoff_template_upload_flow 1e:
   *  "it is no longer shown next to Higher quality"). */
  label?: string;
  showCost?: boolean;
}

export function QualityToggle({ value, onValueChange, label = '4K image', showCost = true }: QualityToggleProps) {
  const knobStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: withTiming(value ? TRACK.width - KNOB_WIDTH : 0, {
          duration: duration.ring,
          easing: curve.emphasized,
        }),
      },
    ],
  }));

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={`Generates at up to 4K resolution and costs ${EDIT_CREDIT_COST.high} credits`}
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      style={styles.container}
    >
      <View style={styles.label}>
        <AppText variant={showCost ? 'sheetText' : 'label'} color={value ? colors.bone : bone(0.75)} numberOfLines={1}>
          {label}
        </AppText>
        {showCost ? (
          <View style={styles.cost}>
            <SparkleIcon size={9} />
            <AppText variant="costTag" color={bone(0.5)} style={styles.costText}>
              {EDIT_CREDIT_COST.high}
            </AppText>
          </View>
        ) : null}
      </View>
      <View style={[styles.track, value && styles.trackOn]}>
        <Animated.View style={[styles.knob, value && styles.knobOn, knobStyle]} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  label: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cost: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  costText: { fontVariant: ['tabular-nums'] },
  track: {
    width: TRACK.width,
    height: TRACK.height,
    borderRadius: 999,
    backgroundColor: white(0.1),
  },
  trackOn: { backgroundColor: colors.ember },
  knob: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: KNOB_WIDTH,
    height: TRACK.height,
    borderRadius: 999,
    backgroundColor: colors.bone,
  },
  knobOn: { backgroundColor: colors.emberInk },
});
