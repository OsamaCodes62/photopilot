// Accessibility contract for the interactive primitives.
//
// Same spirit as primitives.test.tsx (which covers "does it mount, is the
// prop threaded to the right place"), aimed at the other regression this
// codebase actually had: a pressable that renders perfectly and announces
// NOTHING. Every control below is reachable from the editor, and several of
// them are icon-only, where a missing label is not a degraded experience —
// it is a button a screen-reader user cannot identify at all.
//
// What is deliberately NOT asserted here: the specific wording of any
// label. Copy is the call sites' business (EditorScreen decides that its
// kebab is "More options"); what these tests pin down is that the primitive
// exposes a NON-EMPTY name and the right role/state/value, so no call site
// can end up with a nameless control by accident.
//
// VoiceOver/TalkBack focus order, announcement timing and the gesture-only
// surfaces (MaskCanvas, BeforeAfterSlider — neither can be mounted under
// jest-expo at all, see their own headers) stay manual-on-device checks.
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { Text } from 'react-native';
import { PrimaryButton } from '../PrimaryButton';
import { TextButton } from '../TextButton';
import { QuickActionChip } from '../QuickActionChip';
import { ValueSlider } from '../ValueSlider';
import { GlassButton } from '../GlassButton';
import { colors } from '../../colors';

/** A label that exists but is '' or '   ' is the same defect as no label,
 *  and `toBeTruthy()` would pass on neither — so check it properly. */
function expectNonEmptyLabel(label: unknown): void {
  expect(typeof label).toBe('string');
  expect((label as string).trim().length).toBeGreaterThan(0);
}

describe('PrimaryButton accessibility', () => {
  it('announces its visible label as a button', () => {
    const button = render(<PrimaryButton label="Generate" onPress={jest.fn()} />).getByRole('button');
    expectNonEmptyLabel(button.props.accessibilityLabel);
    expect(button.props.accessibilityLabel).toBe('Generate');
  });

  it('takes a widened label plus a hint, and keeps the visible word inside it', () => {
    const button = render(
      <PrimaryButton
        label="Save"
        accessibilityLabel="Save photo"
        accessibilityHint="Saves this version to your photo library"
        onPress={jest.fn()}
      />
    ).getByRole('button');
    expect(button.props.accessibilityLabel).toBe('Save photo');
    // WCAG 2.5.3: a voice-control user says what they can see.
    expect(button.props.accessibilityLabel).toContain('Save');
    expect(button.props.accessibilityHint).toBe('Saves this version to your photo library');
  });

  it('reports disabled as state, not only as a swapped fill', () => {
    const enabled = render(<PrimaryButton label="Generate" onPress={jest.fn()} />).getByRole('button');
    expect(enabled.props.accessibilityState).toMatchObject({ disabled: false });

    const disabled = render(
      <PrimaryButton label="Generate" onPress={jest.fn()} disabled />
    ).getByRole('button');
    expect(disabled.props.accessibilityState).toMatchObject({ disabled: true });
  });
});

describe('TextButton accessibility', () => {
  it('defaults its name to the visible label', () => {
    const button = render(<TextButton label="Reset" onPress={jest.fn()} />).getByRole('button');
    expectNonEmptyLabel(button.props.accessibilityLabel);
    expect(button.props.accessibilityLabel).toBe('Reset');
  });

  it('lets a call site disambiguate a repeated one-word label', () => {
    // Three rows of an edit history all render a button reading exactly
    // "Go back" — the name has to say which step.
    const button = render(
      <TextButton
        label="Go back"
        accessibilityLabel="Go back to Warmer light"
        accessibilityHint="STEP 1 · JUST NOW"
        onPress={jest.fn()}
      />
    ).getByRole('button');
    expect(button.props.accessibilityLabel).toBe('Go back to Warmer light');
    expect(button.props.accessibilityLabel).toContain('Go back');
  });

  it('can announce a dimmed-but-harmless control as disabled', () => {
    const button = render(
      <TextButton label="Undo" accessibilityState={{ disabled: true }} onPress={jest.fn()} />
    ).getByRole('button');
    expect(button.props.accessibilityState).toMatchObject({ disabled: true });
  });
});

describe('QuickActionChip accessibility', () => {
  it('announces its label as a button, unselected by default', () => {
    const chip = render(<QuickActionChip label="Select area" onPress={jest.fn()} />).getByRole('button');
    expectNonEmptyLabel(chip.props.accessibilityLabel);
    expect(chip.props.accessibilityLabel).toBe('Select area');
    expect(chip.props.accessibilityState).toMatchObject({ selected: false });
  });

  it('announces the selected state the ember fill draws', () => {
    const chip = render(
      <QuickActionChip
        label="Area selected"
        selected
        accessibilityHint="Paint over part of the photo"
        onPress={jest.fn()}
      />
    ).getByRole('button');
    expect(chip.props.accessibilityState).toMatchObject({ selected: true });
    expect(chip.props.accessibilityHint).toBe('Paint over part of the photo');
  });
});

describe('ValueSlider accessibility', () => {
  it('is an adjustable named after the parameter, reporting the value the UI shows', () => {
    const slider = render(
      <ValueSlider label="Brightness" valueText="+24" value={24} min={-100} max={100} onChange={jest.fn()} />
    ).getByRole('adjustable');

    expectNonEmptyLabel(slider.props.accessibilityLabel);
    expect(slider.props.accessibilityLabel).toBe('Brightness');
    expect(slider.props.accessibilityValue).toEqual({
      min: -100,
      max: 100,
      now: 24,
      // The big serif readout above the track says "+24", not "24".
      text: '+24',
    });
  });

  it('falls back to the bare number when no formatted value text is given', () => {
    const slider = render(
      <ValueSlider label="Sharpness" value={40} min={0} max={100} onChange={jest.fn()} />
    ).getByRole('adjustable');
    expect(slider.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 40, text: '40' });
  });

  it('offers increment and decrement actions, both named', () => {
    const slider = render(
      <ValueSlider label="Warmth" value={0} min={-100} max={100} onChange={jest.fn()} />
    ).getByRole('adjustable');

    const actions: { name: string; label?: string }[] = slider.props.accessibilityActions;
    expect(actions.map((a) => a.name).sort()).toEqual(['decrement', 'increment']);
    for (const action of actions) {
      expectNonEmptyLabel(action.label);
    }
  });

  it('is OPERABLE, not merely announced: the actions drive the same onChange the drag does', () => {
    const onChange = jest.fn();
    const onChangeEnd = jest.fn();
    const slider = render(
      <ValueSlider
        label="Contrast"
        value={20}
        min={-100}
        max={100}
        onChange={onChange}
        onChangeEnd={onChangeEnd}
      />
    ).getByRole('adjustable');

    fireEvent(slider, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(onChange).toHaveBeenLastCalledWith(25);
    expect(onChangeEnd).toHaveBeenLastCalledWith(25);

    fireEvent(slider, 'accessibilityAction', { nativeEvent: { actionName: 'decrement' } });
    // Still relative to the `value` PROP (20), not to a private internal
    // copy — the caller owns the value, exactly as it does for the drag.
    expect(onChange).toHaveBeenLastCalledWith(15);
    expect(onChangeEnd).toHaveBeenLastCalledWith(15);
  });

  it('clamps at both ends instead of reporting a value outside the range', () => {
    const onChange = jest.fn();
    const { getByRole, rerender } = render(
      <ValueSlider label="Tint" value={98} min={-100} max={100} onChange={onChange} />
    );
    fireEvent(getByRole('adjustable'), 'accessibilityAction', {
      nativeEvent: { actionName: 'increment' },
    });
    expect(onChange).toHaveBeenLastCalledWith(100);

    rerender(<ValueSlider label="Tint" value={100} min={-100} max={100} onChange={onChange} />);
    onChange.mockClear();
    fireEvent(getByRole('adjustable'), 'accessibilityAction', {
      nativeEvent: { actionName: 'increment' },
    });
    // Already at the maximum: no spurious onChange with an unchanged value.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps the track, fill and knob out of the reading order', () => {
    const slider = render(
      <ValueSlider label="Shadows" value={0} min={-100} max={100} onChange={jest.fn()} />
    ).getByRole('adjustable');
    // One adjustable element, not an adjustable plus four stray Views.
    for (const child of slider.children) {
      if (typeof child === 'string') continue;
      expect(child.props.accessibilityElementsHidden).toBe(true);
      expect(child.props.importantForAccessibility).toBe('no-hide-descendants');
    }
  });
});

describe('GlassButton accessibility', () => {
  // The app's icon-only surface: the 44px header circles (back, compare,
  // kebab) and the 54px Adjust button have no text child at all.
  it('announces the caller-supplied label as a button, with state where the glyph is the only cue', () => {
    const button = render(
      <GlassButton
        blurKey="headerCircle"
        tint={colors.tray}
        size={44}
        accessibilityLabel="Compare with the original"
        accessibilityHint="Shows a draggable divider"
        accessibilityState={{ selected: true }}
        onPress={jest.fn()}
      >
        <Text>×</Text>
      </GlassButton>
    ).getByRole('button');

    expectNonEmptyLabel(button.props.accessibilityLabel);
    expect(button.props.accessibilityLabel).toBe('Compare with the original');
    expect(button.props.accessibilityState).toMatchObject({ selected: true });
  });

  it('claims no button role when it is mounted as a plain glass panel', () => {
    const { queryByRole } = render(
      <GlassButton blurKey="headerCircle" tint={colors.tray} size={44}>
        <Text>×</Text>
      </GlassButton>
    );
    expect(queryByRole('button')).toBeNull();
  });
});
