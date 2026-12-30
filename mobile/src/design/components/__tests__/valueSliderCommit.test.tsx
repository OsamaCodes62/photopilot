// mobile/src/design/components/__tests__/valueSliderCommit.test.tsx
//
// The slider's COMMIT contract, which is the whole of the Android
// slowness fix: with a `liveValue`, a drag must not call `onChange` at all,
// because in the Adjust sheet `onChange` is a zustand write — a new Project
// object, a re-render of EditorScreen, and (before this) an effect that
// wrote all nine adjustment SharedValues back over the one the gesture had
// just set, 60-120 times a second.
//
// What is asserted here is the CONTRACT, not the gesture: jest-expo mocks
// Reanimated and react-native-gesture-handler, so no worklet runs and the
// pan cannot be simulated. The accessibility increment path is the same
// code path by construction — ValueSlider's header says so and its
// handler is written to mirror pan.onUpdate + pan.onEnd exactly — so
// driving it through `onAccessibilityAction` tests the branch that matters.
// Drag smoothness itself stays a manual on-device check.
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ValueSlider } from '../ValueSlider';
import type { SharedValue } from 'react-native-reanimated';

const box = (n: number) => ({ value: n }) as SharedValue<number>;

function increment(getByRole: ReturnType<typeof render>['getByRole']) {
  fireEvent(getByRole('adjustable'), 'accessibilityAction', {
    nativeEvent: { actionName: 'increment' },
  });
}

describe('ValueSlider commit contract', () => {
  it('with a liveValue, a change writes the shared value and commits ONCE via onChangeEnd', () => {
    const onChange = jest.fn();
    const onChangeEnd = jest.fn();
    const live = box(0);
    const { getByRole } = render(
      <ValueSlider
        label="Brightness"
        value={0}
        min={-100}
        max={100}
        liveValue={live}
        onChange={onChange}
        onChangeEnd={onChangeEnd}
      />
    );

    increment(getByRole);

    expect(live.value).toBe(5);
    // The expensive one. Never called while a liveValue is driving the UI.
    expect(onChange).not.toHaveBeenCalled();
    expect(onChangeEnd).toHaveBeenCalledTimes(1);
    expect(onChangeEnd).toHaveBeenCalledWith(5);
  });

  it('without a liveValue, onChange still fires — BrushMaskScreen relies on it', () => {
    const onChange = jest.fn();
    const onChangeEnd = jest.fn();
    const { getByRole } = render(
      <ValueSlider
        label="Brush size"
        value={40}
        min={8}
        max={120}
        anchorFillToZero={false}
        onChange={onChange}
        onChangeEnd={onChangeEnd}
      />
    );

    increment(getByRole);

    expect(onChange).toHaveBeenCalledWith(45);
    expect(onChangeEnd).toHaveBeenCalledWith(45);
  });

  it('clamps at the range end and reports nothing at all when the value cannot move', () => {
    const onChange = jest.fn();
    const onChangeEnd = jest.fn();
    const live = box(100);
    const { getByRole } = render(
      <ValueSlider
        label="Brightness"
        value={100}
        min={-100}
        max={100}
        liveValue={live}
        onChange={onChange}
        onChangeEnd={onChangeEnd}
      />
    );

    increment(getByRole);

    expect(onChange).not.toHaveBeenCalled();
    expect(onChangeEnd).not.toHaveBeenCalled();
  });
});
