// Live-drag smoothness and the exact double-tap-to-reset gesture feel are
// manual on-device checks. This covers what's testable without Skia (this
// sheet has no Skia dependency at all, unlike imaging/'s hard pieces): tab
// switching preserves each value, Reset's dimmed state matches
// adjustmentsAreNeutral, and Rotate/Flip each open a picker in the same slot
// (AdjustSheet's openPicker) — Rotate two momentary Left/Right actions via
// onRotate, Flip two independent axis toggles via onFlipToggle. Crop no
// longer opens a picker here at all: choosing WHICH part of the photo means
// aiming at the photo, which needs the whole screen, so the button hands off
// to imaging/CropScreen.tsx via onOpenCrop.
import React, { useMemo, useState } from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { AdjustSheet } from '../AdjustSheet';
import type { AdjustmentSharedValues } from '../../imaging/adjustFilter';
import { neutralAdjustments } from '../../domain/types';
import type { Adjustments } from '../../domain/types';
import type { FlipAxis, RotateDirection } from '../AdjustSheet';

/** Stand-ins for the nine SharedValues EditorScreen owns. Plain `{ value }`
 *  boxes: what this sheet does with them is hand them to ValueSlider and to
 *  the animated readout, and the thing that actually writes them is a
 *  UI-thread gesture worklet — which, like drag smoothness itself (see this
 *  file's header), is a manual on-device check, not something jest's
 *  Reanimated mock can exercise. */
function stubAdjustValues(): AdjustmentSharedValues {
  const box = () => ({ value: 0 }) as AdjustmentSharedValues['brightness'];
  return {
    brightness: box(),
    contrast: box(),
    highlights: box(),
    shadows: box(),
    saturation: box(),
    vibrance: box(),
    warmth: box(),
    tint: box(),
    sharpness: box(),
  };
}

function Harness({ initial = neutralAdjustments() }: { initial?: Adjustments }) {
  // Stable across renders, exactly as EditorScreen's own useMemo makes it.
  const adjustValues = useMemo(stubAdjustValues, []);
  const [adjustments, setAdjustments] = useState(initial);
  const [rotate, setRotate] = useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  return (
    <AdjustSheet
      adjustments={adjustments}
      adjustValues={adjustValues}
      rotate={rotate}
      flipH={flipH}
      flipV={flipV}
      cropped={false}
      onAdjustmentChange={(key, value) => setAdjustments((a) => ({ ...a, [key]: value }))}
      onReset={() => {
        setAdjustments(neutralAdjustments());
        setRotate(0);
        setFlipH(false);
        setFlipV(false);
      }}
      onDone={jest.fn()}
      onRotate={(direction) =>
        setRotate((r) => (((r + (direction === 'right' ? 90 : 270)) % 360) as 0 | 90 | 180 | 270))
      }
      onFlipToggle={(axis) => (axis === 'horizontal' ? setFlipH((f) => !f) : setFlipV((f) => !f))}
      onOpenCrop={jest.fn()}
    />
  );
}

/** Every prop AdjustSheet requires, as no-op mocks — spread this and
 *  override just what a test cares about, so a future required prop only
 *  needs adding here once instead of in every direct-render test below. */
function baseProps() {
  return {
    adjustments: neutralAdjustments(),
    adjustValues: stubAdjustValues(),
    rotate: 0 as const,
    flipH: false,
    flipV: false,
    cropped: false,
    onAdjustmentChange: jest.fn(),
    onReset: jest.fn(),
    onDone: jest.fn(),
    onRotate: jest.fn() as jest.Mock<void, [RotateDirection]>,
    onFlipToggle: jest.fn() as jest.Mock<void, [FlipAxis]>,
    onOpenCrop: jest.fn(),
  };
}

/** What the big value block shows.
 *
 *  `includeHiddenElements` because the readout is deliberately hidden from
 *  the accessibility tree — the Pressable around it already announces
 *  "Brightness, +24", and a focusable text field there would be a second,
 *  wrong stop for a screen reader. RNTL excludes such elements by default. */
function readout(
  getByTestId: (id: string, options?: { includeHiddenElements: boolean }) => {
    props: Record<string, unknown>;
  }
): string {
  return getByTestId('adjust-value', { includeHiddenElements: true }).props.defaultValue as string;
}

describe('AdjustSheet', () => {
  it('defaults to Brightness, showing its value and the parameter name', () => {
    const { getByTestId, getAllByText } = render(
      <Harness initial={{ ...neutralAdjustments(), brightness: 24 }} />
    );
    // The big readout is a TextInput now, so a UI-thread worklet can rewrite
    // it during a drag without a render (AnimatedSignedValue.tsx). Its text
    // at rest comes from `defaultValue`; the drag itself is a manual
    // on-device check, as it always was.
    expect(readout(getByTestId)).toBe('+24');
    // "Brightness" appears twice — once as the value block's param name,
    // once as its own tab label. The rendered casing is uppercase for the
    // former (type.adjustParam's textTransform), but that's a style, not
    // the underlying text content RNTL matches against.
    expect(getAllByText('Brightness').length).toBe(2);
  });

  it('switching tabs preserves each parameter\'s own value', () => {
    const { getByText, getByTestId } = render(
      <Harness initial={{ ...neutralAdjustments(), brightness: 24, contrast: -15 }} />
    );
    expect(readout(getByTestId)).toBe('+24');

    fireEvent.press(getByText('Contrast'));
    expect(readout(getByTestId)).toBe('-15');

    fireEvent.press(getByText('Brightness'));
    expect(readout(getByTestId)).toBe('+24');
  });

  it('Reset zeroes all five parameters and the rotation', () => {
    const { getByText, getByTestId } = render(
      <Harness initial={{ ...neutralAdjustments(), brightness: 24, warmth: -10 }} />
    );
    fireEvent.press(getByText('Reset'));
    expect(readout(getByTestId)).toBe('0'); // brightness, now neutral
    fireEvent.press(getByText('Warmth'));
    expect(readout(getByTestId)).toBe('0');
  });

  describe('Rotate picker', () => {
    // "Rotate" is ambiguous by plain text once the picker is open — its own
    // section-label heading reads "Rotate" too (RotatePicker) — so every
    // press of the transform-row button goes through getByRole, same as Flip.
    it('tapping Rotate opens a picker offering Left and Right, instead of rotating immediately', () => {
      const onRotate = jest.fn();
      const { getByText, getByRole, queryByText } = render(<AdjustSheet {...baseProps()} onRotate={onRotate} />);
      expect(queryByText('Rotate left')).toBeNull();
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(getByText('Rotate left')).toBeTruthy();
      expect(getByText('Rotate right')).toBeTruthy();
      expect(onRotate).not.toHaveBeenCalled();
    });

    it('picking a direction calls onRotate with that direction and leaves the picker open', () => {
      const onRotate = jest.fn();
      const { getByText, getByRole } = render(<AdjustSheet {...baseProps()} onRotate={onRotate} />);
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      fireEvent.press(getByText('Rotate right'));
      expect(onRotate).toHaveBeenCalledWith('right');
      // Unlike Crop's single-select, picking a direction doesn't close the
      // picker — nudging the same way again (e.g. two rights for 180°) is
      // the common case.
      expect(getByText('Rotate left')).toBeTruthy();

      fireEvent.press(getByText('Rotate left'));
      expect(onRotate).toHaveBeenCalledWith('left');
      expect(onRotate).toHaveBeenCalledTimes(2);
    });

    it('pressing Rotate again while the picker is open closes it without rotating', () => {
      const onRotate = jest.fn();
      const { getByText, getByRole, queryByText } = render(<AdjustSheet {...baseProps()} onRotate={onRotate} />);
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(getByText('Rotate right')).toBeTruthy();
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(queryByText('Rotate right')).toBeNull();
      expect(onRotate).not.toHaveBeenCalled();
    });

    it('opening Rotate while Flip is open closes Flip — only one picker at a time', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Vertical')).toBeTruthy();
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(queryByText('Vertical')).toBeNull();
      expect(getByText('Rotate right')).toBeTruthy();
    });

    it('Reset closes an open Rotate picker', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(getByText('Rotate right')).toBeTruthy();
      fireEvent.press(getByText('Reset'));
      expect(queryByText('Rotate right')).toBeNull();
    });

    it('the picker\'s own back button closes it too, same as re-tapping Rotate', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Rotate' }));
      expect(getByText('Rotate right')).toBeTruthy();
      fireEvent.press(getByRole('button', { name: 'Back to adjust' }));
      expect(queryByText('Rotate right')).toBeNull();
    });
  });

  describe('Crop', () => {
    it('hands off to the full-screen crop instead of opening a picker in the sheet', () => {
      const onOpenCrop = jest.fn();
      const { getByText, queryByText } = render(<AdjustSheet {...baseProps()} onOpenCrop={onOpenCrop} />);

      fireEvent.press(getByText('Crop'));

      expect(onOpenCrop).toHaveBeenCalledTimes(1);
      // No ratio list appears here any more — the strip lives in CropScreen,
      // beneath the photo you are actually aiming.
      expect(queryByText('Square')).toBeNull();
      expect(queryByText('Original')).toBeNull();
    });

    it('leaves another open picker alone — the sheet is still there when crop closes', () => {
      const { getByText, getByRole } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Vertical')).toBeTruthy();

      fireEvent.press(getByText('Crop'));

      expect(getByText('Vertical')).toBeTruthy();
    });

    it('never reads as selected — it opens another screen rather than a slot in this one', () => {
      const { getByText, getByRole } = render(<AdjustSheet {...baseProps()} />);
      fireEvent.press(getByText('Crop'));
      expect(getByRole('button', { name: 'Crop' }).props.accessibilityState).toMatchObject({
        selected: false,
      });
    });
  });

  describe('Flip picker', () => {
    // "Flip" is ambiguous by plain text once the picker is open — its own
    // section-label heading reads "Flip" too (FlipAxisPicker) — so every
    // press of the transform-row button goes through getByRole, which
    // targets that Pressable specifically, not the label text.
    it('tapping Flip opens a picker offering both axes, instead of a single horizontal-only toggle', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      expect(queryByText('Horizontal')).toBeNull();
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Horizontal')).toBeTruthy();
      expect(getByText('Vertical')).toBeTruthy();
    });

    it('picking an axis calls onFlipToggle with that axis and leaves the picker open', () => {
      const onFlipToggle = jest.fn();
      const { getByText, getByRole } = render(<AdjustSheet {...baseProps()} onFlipToggle={onFlipToggle} />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      fireEvent.press(getByText('Horizontal'));
      expect(onFlipToggle).toHaveBeenCalledWith('horizontal');
      // Unlike Crop's single-select, picking one axis doesn't close the
      // picker — the user may still want to toggle the other one.
      expect(getByText('Vertical')).toBeTruthy();
    });

    it('both axes can be toggled independently, and both read back checked', () => {
      const { getByText, getByRole } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      fireEvent.press(getByText('Horizontal'));
      fireEvent.press(getByText('Vertical'));
      expect(getByRole('checkbox', { name: 'Horizontal' }).props.accessibilityState).toMatchObject({
        checked: true,
      });
      expect(getByRole('checkbox', { name: 'Vertical' }).props.accessibilityState).toMatchObject({
        checked: true,
      });
      // Re-open confirms the toggles actually persisted into geometry, not
      // just local picker state — closing and reopening the picker doesn't
      // lose them.
      fireEvent.press(getByRole('button', { name: 'Flip' })); // close
      fireEvent.press(getByRole('button', { name: 'Flip' })); // reopen
      expect(getByRole('checkbox', { name: 'Horizontal' }).props.accessibilityState).toMatchObject({
        checked: true,
      });
    });

    it('pressing Flip again while the picker is open closes it', () => {
      const onFlipToggle = jest.fn();
      const { getByText, getByRole, queryByText } = render(
        <AdjustSheet {...baseProps()} onFlipToggle={onFlipToggle} />
      );
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Vertical')).toBeTruthy();
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(queryByText('Vertical')).toBeNull();
      expect(onFlipToggle).not.toHaveBeenCalled();
    });

    it('Reset closes an open Flip picker', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Vertical')).toBeTruthy();
      fireEvent.press(getByText('Reset'));
      expect(queryByText('Vertical')).toBeNull();
    });

    it('the picker\'s own back button closes it too, same as re-tapping Flip', () => {
      const { getByText, getByRole, queryByText } = render(<Harness />);
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByText('Vertical')).toBeTruthy();
      fireEvent.press(getByRole('button', { name: 'Back to adjust' }));
      expect(queryByText('Vertical')).toBeNull();
    });
  });

  describe('Transform row indicators', () => {
    // "Active" (ember label) used to mean "has a non-default value applied"
    // OR'd with "is the open picker", which could leave more than one of
    // Crop/Rotate/Flip lit up at once — reading as "these are all selected"
    // when only one picker was ever actually open. It now means only the
    // latter; "has a non-default value" is the separate dot below, tested
    // here via its accessibilityLabel side effect (matching the tabs'
    // "<label>, changed" convention above) since the dot itself is a bare,
    // unlabelled View.
    it('a changed crop/rotate/flip gets a dot (via its ", changed" accessibility label), even with no picker open', () => {
      const { getByRole } = render(
        <AdjustSheet {...baseProps()} cropped rotate={90} flipH />
      );
      expect(getByRole('button', { name: 'Crop' }).props.accessibilityLabel).toBe('Crop, changed');
      expect(getByRole('button', { name: 'Rotate' }).props.accessibilityLabel).toBe('Rotate, changed');
      expect(getByRole('button', { name: 'Flip' }).props.accessibilityLabel).toBe('Flip, changed');
    });

    it('plain labels — no dot — when Crop/Rotate/Flip are all at their defaults', () => {
      const { getByRole } = render(<AdjustSheet {...baseProps()} />);
      expect(getByRole('button', { name: 'Crop' }).props.accessibilityLabel).toBe('Crop');
      expect(getByRole('button', { name: 'Rotate' }).props.accessibilityLabel).toBe('Rotate');
      expect(getByRole('button', { name: 'Flip' }).props.accessibilityLabel).toBe('Flip');
    });

    it('none of Crop/Rotate/Flip read as selected when no picker is open, even with non-default values applied', () => {
      const { getByRole } = render(
        <AdjustSheet {...baseProps()} cropped rotate={90} flipH />
      );
      expect(getByRole('button', { name: 'Crop' }).props.accessibilityState).toMatchObject({ selected: false });
      expect(getByRole('button', { name: 'Rotate' }).props.accessibilityState).toMatchObject({ selected: false });
      expect(getByRole('button', { name: 'Flip' }).props.accessibilityState).toMatchObject({ selected: false });
    });

    it('only the open picker\'s button reads as selected, even while the others have non-default values applied', () => {
      const { getByRole } = render(
        <AdjustSheet {...baseProps()} cropped rotate={90} flipH />
      );
      fireEvent.press(getByRole('button', { name: 'Flip' }));
      expect(getByRole('button', { name: 'Flip' }).props.accessibilityState).toMatchObject({ selected: true });
      // The photo is cropped and Rotate is at 90° — both non-default — but
      // neither picker is open, so neither reads as selected.
      expect(getByRole('button', { name: 'Crop' }).props.accessibilityState).toMatchObject({ selected: false });
      expect(getByRole('button', { name: 'Rotate' }).props.accessibilityState).toMatchObject({ selected: false });
    });
  });
});
