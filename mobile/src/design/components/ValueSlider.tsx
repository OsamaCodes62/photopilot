// mobile/src/design/components/ValueSlider.tsx
//
// Step 21. Keeps src/ui/components/Slider.tsx's gesture math verbatim
// (Gesture.Race(pan, tap), e.x / trackWidth.value, clamp 0-1, min + ratio *
// (max-min)) — it's already correct. Replaces the render entirely: fill
// anchored to the parameter's zero point (valueSliderMath.ts), integers not
// PhotoLab's 0-1-scale rounding, a 28px bone knob instead of an 18px dark
// one, and no header row — the caller (AdjustSheet) owns the big 44px
// serif value above this.
//
// Performance: a drag samples at the display's refresh rate, so anything
// this component does per sample runs 60-120 times a second. The version
// that shipped called `runOnJS(onChange)` on every one of them, and in the
// Adjust sheet that landed in a zustand write — a whole new Project object,
// a re-render of EditorScreen, and a useEffect that wrote all nine
// adjustment SharedValues back over the one the gesture had just set. The
// photo lagged the knob by a visible margin on Android.
//
// So a caller that has a SharedValue for this parameter passes it as
// `liveValue`, and the drag writes it FROM THE WORKLET with no JS hop at
// all — which is what imaging/adjustFilter.ts assumed all along ("a slider
// drag rebuilds the render pipeline in a worklet, entirely on the UI
// thread — no JS round trip"). The knob and fill below animate off the same
// SharedValue rather than off a React prop, so the whole drag is one
// UI-thread loop and React hears about it exactly once, at the end, through
// `onChangeEnd`.
//
// Callers with no SharedValue (BrushMaskScreen's brush-size slider) are
// unchanged: without `liveValue`, `onChange` still fires per sample.
//
// Accessibility: pan/tap are the ONLY pointer paths to a value, so without
// accessibilityActions this control is announceable but not operable — a
// screen-reader user can hear "Brightness, +24" and have no way to change
// it. `onAccessibilityAction` below therefore calls the very same
// `onChange`/`onChangeEnd` the gestures do (never a private setter), so the
// increment/decrement path can't drift from the drag path. `label` is
// required rather than optional on purpose: an unnamed slider is the exact
// defect this component had.
import React, { useCallback, useEffect } from 'react';
import {
  AccessibilityActionEvent,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { colors } from '../colors';
import { shadow } from '../elevation';
import { fillSpan, valueFromRatio, valuePercent, zeroPercent } from './valueSliderMath';

const ROW_HEIGHT = 52;
const TRACK_HEIGHT = 3;
const KNOB_SIZE = 28;
const ZERO_TICK_WIDTH = 1;
const ZERO_TICK_HEIGHT = 10;
/** One increment/decrement per screen-reader swipe. 5 of the parameter's
 *  own integer units — a -100..100 range needs 40 swipes end to end at 5,
 *  which is tolerable; at 1 it would need 200. */
const A11Y_STEP = 5;

interface ValueSliderProps {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onChangeEnd?: (value: number) => void;
  /** What this slider adjusts, in the user's words — "Brightness",
   *  "Warmth". Announced as the control's name. */
  label: string;
  /** The value as the UI writes it ("+24", "-15", "0"). Announced instead
   *  of the bare number so the screen reader says what the big serif
   *  readout above the track says. Defaults to `String(value)`. */
  valueText?: string;
  accessibilityHint?: string;
  /** Every AdjustSheet parameter this component was built for is bipolar (or
   *  has zero at its own range minimum, per valueSliderMath.ts's own
   *  comment) — `0` always falls somewhere inside `[min, max]`, so anchoring
   *  the fill to it is always meaningful. A pure-magnitude range that
   *  doesn't include zero at all (BrushMaskScreen.tsx's brush-size slider,
   *  8-120) breaks that assumption: zeroPercent() lands well below 0%, and
   *  an unclipped `left: -7%` fill/tick bleeds out of the track to the left,
   *  into whatever sits next to it. Set this to `false` for that case — the
   *  fill then anchors to the track's own left edge like an ordinary
   *  min-to-max slider, and the zero tick (meaningless here) doesn't render
   *  at all. Defaults to `true`, so every existing caller is unaffected. */
  anchorFillToZero?: boolean;
  /** The caller's own SharedValue for this parameter. When given, a drag
   *  writes it directly from the gesture worklet and `onChange` is NOT
   *  called per sample — React learns the new value once, at the end of the
   *  gesture, via `onChangeEnd`. See this file's header. */
  liveValue?: SharedValue<number>;
}

export function ValueSlider({
  value,
  min,
  max,
  onChange,
  onChangeEnd,
  label,
  valueText,
  accessibilityHint,
  anchorFillToZero = true,
  liveValue,
}: ValueSliderProps) {
  const trackWidth = useSharedValue(0);
  // The value the KNOB and FILL are drawn from. It is the caller's own
  // SharedValue when there is one, so the drag has a single source of truth
  // shared with whatever else reads it (the photo's colour matrix, the big
  // readout above); otherwise it is this component's own, and exists only
  // so the two drawing paths below stay identical.
  const fallback = useSharedValue(value);
  const live = liveValue ?? fallback;
  const commitPerSample = liveValue === undefined;

  // Follows the prop when the value changes from OUTSIDE a drag — Reset, a
  // switch to another parameter's tab, a project load. It cannot fight a
  // drag, because during one the prop no longer moves.
  useEffect(() => {
    live.value = value;
  }, [value, live]);

  const handleChangeEnd = useCallback(
    (next: number) => onChangeEnd?.(next),
    [onChangeEnd]
  );

  const handleAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      const action = event.nativeEvent.actionName;
      if (action !== 'increment' && action !== 'decrement') return;
      const delta = action === 'increment' ? A11Y_STEP : -A11Y_STEP;
      const next = Math.max(min, Math.min(max, value + delta));
      if (next === value) return;
      // Exactly what pan.onUpdate + pan.onEnd do, in the same order — the
      // shared value first (so the knob moves), then the same commit the
      // gesture makes. Committing per sample is still gated the same way,
      // so a `liveValue` caller is not told twice about one step.
      live.value = next;
      if (commitPerSample) onChange(next);
      onChangeEnd?.(next);
    },
    [value, min, max, onChange, onChangeEnd, live, commitPerSample]
  );

  const pan = Gesture.Pan()
    .onUpdate((e) => {
      const width = trackWidth.value;
      if (width > 0) {
        const next = valueFromRatio(e.x / width, min, max);
        live.value = next;
        if (commitPerSample) runOnJS(onChange)(next);
      }
    })
    .onEnd(() => {
      runOnJS(handleChangeEnd)(live.value);
    });

  const tap = Gesture.Tap().onEnd((e) => {
    const width = trackWidth.value;
    if (width > 0) {
      const next = valueFromRatio(e.x / width, min, max);
      live.value = next;
      if (commitPerSample) runOnJS(onChange)(next);
      runOnJS(handleChangeEnd)(next);
    }
  });

  const composed = Gesture.Race(pan, tap);

  const zeroPct = zeroPercent(min, max);

  // Drawn on the UI thread from `live`, not from the `value` prop — that is
  // what lets the knob track the finger while React is not re-rendering.
  const fillStyle = useAnimatedStyle(() => {
    if (!anchorFillToZero) {
      return { left: '0%', width: `${valuePercent(live.value, min, max)}%` };
    }
    const span = fillSpan(live.value, min, max);
    return { left: `${span.leftPct}%`, width: `${span.widthPct}%` };
  });

  const knobStyle = useAnimatedStyle(() => ({
    left: `${valuePercent(live.value, min, max)}%`,
  }));

  return (
    <GestureDetector gesture={composed}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityHint={accessibilityHint}
        accessibilityValue={{ min, max, now: value, text: valueText ?? String(value) }}
        accessibilityActions={[
          { name: 'increment', label: `Increase ${label}` },
          { name: 'decrement', label: `Decrease ${label}` },
        ]}
        onAccessibilityAction={handleAccessibilityAction}
        style={styles.row}
        onLayout={(e) => {
          trackWidth.value = e.nativeEvent.layout.width;
        }}
      >
        {/* Track, zero tick, fill and knob are one drawing of the value the
            wrapper above already announces — none of them is a separate
            thing to land on. */}
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={styles.track}
        >
          {anchorFillToZero && <View style={[styles.zeroTick, { left: `${zeroPct}%` }]} />}
          <Animated.View style={[styles.fill, fillStyle]} />
        </View>
        <Animated.View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.knob, knobStyle]}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  row: {
    height: ROW_HEIGHT,
    justifyContent: 'center',
  },
  track: {
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    backgroundColor: colors.trackDark,
  },
  fill: {
    position: 'absolute',
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    backgroundColor: colors.emberFill,
  },
  zeroTick: {
    position: 'absolute',
    top: -(ZERO_TICK_HEIGHT - TRACK_HEIGHT) / 2,
    width: ZERO_TICK_WIDTH,
    height: ZERO_TICK_HEIGHT,
    marginLeft: -ZERO_TICK_WIDTH / 2,
    backgroundColor: colors.zeroTick,
  },
  knob: {
    position: 'absolute',
    top: (ROW_HEIGHT - KNOB_SIZE) / 2,
    width: KNOB_SIZE,
    height: KNOB_SIZE,
    borderRadius: KNOB_SIZE / 2,
    marginLeft: -KNOB_SIZE / 2,
    backgroundColor: colors.bone,
    boxShadow: shadow.sliderKnob,
  } as ViewStyle,
});
