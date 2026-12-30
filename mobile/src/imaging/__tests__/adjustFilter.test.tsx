// Real-time smoothness ("no frame drops on the oldest target device", Step
// 15's own acceptance clause) is a manual on-device check, not something
// Jest can assert. This asserts the two things that ARE testable: the
// derived color matrix matches the same math path buildColorMatrix already
// tests directly, and the sharpen filter's null-at-zero / present-above-zero
// boundary is respected. It's also the regression guard for a real bug this
// change surfaced: the Worklets babel plugin captures a worklet's closure by
// value at its definition site, not via normal hoisting — colorMatrix.ts's
// helpers had to move above buildColorMatrix, or this suite fails with
// "identityMatrix is not a function" despite typechecking and reading fine.
import React from 'react';
import { render } from '@testing-library/react-native';
import { useSharedValue } from 'react-native-reanimated';
import { computeSharpenKernel, useAdjustColorMatrix } from '../adjustFilter';
import { buildColorMatrix } from '../../rendering/colorMatrix';
import { toAdjustmentValues } from '../../domain/adjustAdapter';
import type { Adjustments } from '../../domain/types';

function ColorMatrixProbe({
  adjustments,
  onResult,
}: {
  adjustments: Adjustments;
  onResult: (matrix: number[]) => void;
}) {
  const brightness = useSharedValue(adjustments.brightness);
  const contrast = useSharedValue(adjustments.contrast);
  const highlights = useSharedValue(adjustments.highlights);
  const shadows = useSharedValue(adjustments.shadows);
  const saturation = useSharedValue(adjustments.saturation);
  const vibrance = useSharedValue(adjustments.vibrance);
  const warmth = useSharedValue(adjustments.warmth);
  const tint = useSharedValue(adjustments.tint);
  const sharpness = useSharedValue(adjustments.sharpness);
  const matrix = useAdjustColorMatrix({ brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness });
  onResult(matrix.value);
  return null;
}

describe('useAdjustColorMatrix', () => {
  it('matches buildColorMatrix(toAdjustmentValues(...)) directly, for all channel-gain values', () => {
    const adjustments: Adjustments = { brightness: 40, contrast: 20, highlights: 15, shadows: -10, saturation: -10, vibrance: 5, warmth: 30, tint: -5, sharpness: 77 };
    let captured: number[] | undefined;
    render(<ColorMatrixProbe adjustments={adjustments} onResult={(m) => (captured = m)} />);

    const expected = buildColorMatrix(toAdjustmentValues({ ...adjustments, sharpness: 0 }));
    expect(captured).toEqual(expected);
  });

  it('sharpness does not perturb the color matrix — it has no representation there', () => {
    const base: Adjustments = { brightness: 10, contrast: 5, highlights: 0, shadows: 0, saturation: 0, vibrance: 0, warmth: -5, tint: 0, sharpness: 0 };
    let withZeroSharp: number[] | undefined;
    let withMaxSharp: number[] | undefined;
    render(<ColorMatrixProbe adjustments={base} onResult={(m) => (withZeroSharp = m)} />);
    render(<ColorMatrixProbe adjustments={{ ...base, sharpness: 100 }} onResult={(m) => (withMaxSharp = m)} />);

    expect(withMaxSharp).toEqual(withZeroSharp);
  });
});

// The actual Skia call (useSharpenFilter, MakeMatrixConvolution) has no
// working jest-expo mock to test against — see adjustFilter.ts's own header
// comment. This is the pure kernel math it's built from.
describe('computeSharpenKernel', () => {
  it('is null at 0 and below (skip the convolution entirely rather than pay for a no-op)', () => {
    expect(computeSharpenKernel(0)).toBeNull();
    expect(computeSharpenKernel(-10)).toBeNull();
  });

  it('center = 1+4s, edge = -s, using applyAcutance\'s own 0..0.6 ceiling', () => {
    const kernel = computeSharpenKernel(100); // 100% -> s = 1 * 0.6 = 0.6
    expect(kernel).not.toBeNull();
    expect(kernel!.edge).toBeCloseTo(-0.6);
    expect(kernel!.center).toBeCloseTo(1 + 4 * 0.6);
  });

  it('clamps above 100 to the same ceiling as exactly 100', () => {
    expect(computeSharpenKernel(250)).toEqual(computeSharpenKernel(100));
  });
});
