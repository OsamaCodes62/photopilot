import { TRAY_BASE_HEIGHT } from '../../design/layout';
import { computeStageAvailableSpace, stagePadBottom } from '../stageLayout';

describe('stagePadBottom', () => {
  it('Adjust is 336 — the code is authoritative over the README\'s two disagreeing figures', () => {
    expect(stagePadBottom('adjust')).toBe(336);
  });

  it('More tools (advanced) is 320', () => {
    expect(stagePadBottom('advanced')).toBe(320);
  });

  it('no sheet (null) is 4', () => {
    expect(stagePadBottom(null)).toBe(4);
  });

  it('every sheet other than adjust/advanced is 4, same as null', () => {
    for (const sheet of ['import', 'refine', 'history', 'export', 'menu'] as const) {
      expect(stagePadBottom(sheet)).toBe(4);
    }
  });
});

describe('computeStageAvailableSpace', () => {
  const base = {
    windowWidth: 390,
    windowHeight: 844,
    safeAreaTop: 47,
    safeAreaBottom: 34,
    keyboardHeight: 0,
    sheet: null,
    promptFocused: false,
  };

  it('subtracts the stage horizontal padding (10px each side) from window width', () => {
    const { maxWidth } = computeStageAvailableSpace(base);
    expect(maxWidth).toBe(390 - 10 * 2);
  });

  it('opening the Adjust sheet reserves 336px at the bottom and reports it as bottomInset', () => {
    const none = computeStageAvailableSpace(base);
    const adjust = computeStageAvailableSpace({ ...base, sheet: 'adjust' });
    expect(adjust.bottomInset).toBe(336);
    expect(adjust.maxHeight).toBeLessThan(none.maxHeight);
    // The inset goes 4 -> 336, but the tray goes away with it (display:none,
    // see EditorScreen.tsx), so the photo only loses the difference between
    // the two: 332 of new sheet, minus the 134 of tray it no longer pays for.
    expect(none.maxHeight - adjust.maxHeight).toBe(336 - 4 - TRAY_BASE_HEIGHT);
  });

  describe('the prompt tray\'s own height', () => {
    // The bug this guards: stageLayout used to leave the tray out entirely,
    // so maxHeight ran TRAY_BASE_HEIGHT + safeAreaBottom too generous and
    // PhotoStage had to correct it by measuring its own (mid-animation)
    // frame — arriving ~760ms late, which is what made the photo snap to a
    // second, smaller size long after the keyboard had finished opening.
    // See PhotoStage.tsx's header and StageAvailableSpace#maxHeight.
    it('comes out of maxHeight whenever no sheet is open', () => {
      // 844 - topChrome(97) - [bottomInset(4) + tray(134) + safeAreaBottom(34)] - padV(14)
      expect(computeStageAvailableSpace(base).maxHeight).toBe(561);
    });

    it('is not charged while a sheet is open — the tray is display:none then', () => {
      // 844 - 97 - [336 + 0 + 34] - 14
      expect(computeStageAvailableSpace({ ...base, sheet: 'adjust' }).maxHeight).toBe(363);
    });

    it('leaves maxHeight equal to the frame PhotoStage actually gets, so the box never spills past it', () => {
      // PhotoStage's frame is flex:1 below the in-flow tray, with its own
      // paddingTop/paddingBottom and an animated marginBottom of bottomInset.
      // Its content box therefore measures:
      const space = computeStageAvailableSpace({ ...base, keyboardHeight: 336, promptFocused: true });
      const trayHeight = TRAY_BASE_HEIGHT + 38 + base.safeAreaBottom; // grown field + its own bottom inset
      const frameContentBox =
        base.windowHeight - trayHeight - space.bottomInset - space.topInset - 14; // stage.padV
      expect(space.maxHeight).toBe(frameContentBox);
    });
  });

  describe('restingMaxHeight', () => {
    // PhotoStage lays out and paints at this size and expresses every
    // smaller state as a scale of it — so it has to be the LARGEST value
    // maxHeight ever takes on this window, and it has to be completely
    // unaffected by the transitions it is meant to survive. See
    // PhotoStage.tsx's header for what a render size that moves costs.
    it('equals maxHeight with nothing open', () => {
      const space = computeStageAvailableSpace(base);
      expect(space.restingMaxHeight).toBe(space.maxHeight);
    });

    it('does not move for the keyboard, a sheet or prompt focus — the three things that move maxHeight', () => {
      const resting = computeStageAvailableSpace(base).restingMaxHeight;
      for (const variant of [
        { keyboardHeight: 336 },
        { promptFocused: true },
        { sheet: 'adjust' as const },
        { sheet: 'advanced' as const },
        { keyboardHeight: 336, promptFocused: true },
      ]) {
        const space = computeStageAvailableSpace({ ...base, ...variant });
        expect(space.restingMaxHeight).toBe(resting);
        expect(space.maxHeight).toBeLessThanOrEqual(resting);
      }
    });

    it('tracks the window and the insets, which is all it may track', () => {
      expect(computeStageAvailableSpace({ ...base, windowHeight: 956 }).restingMaxHeight).toBe(
        computeStageAvailableSpace(base).restingMaxHeight + (956 - 844)
      );
    });
  });

  it('focusing the prompt — before any keyboard height arrives — reserves stage.promptGrow (38px) more, not a blanket percentage shrink', () => {
    const unfocused = computeStageAvailableSpace(base);
    const focused = computeStageAvailableSpace({ ...base, promptFocused: true });
    expect(unfocused.maxHeight - focused.maxHeight).toBe(38);
  });

  it('a keyboard taller than the default sheet inset reserves the keyboard height instead', () => {
    const withKeyboard = computeStageAvailableSpace({ ...base, keyboardHeight: 300 });
    const withoutKeyboard = computeStageAvailableSpace(base);
    expect(withKeyboard.maxHeight).toBeLessThan(withoutKeyboard.maxHeight);
  });

  it('topInset clears safeAreaTop plus the 44px header bar plus 6px canvas padding', () => {
    expect(computeStageAvailableSpace(base).topInset).toBe(47 + 50);
    expect(computeStageAvailableSpace({ ...base, safeAreaTop: 59 }).topInset).toBe(59 + 50);
  });

  describe('trayLift', () => {
    it('is 0 while the keyboard is hidden, regardless of sheet or focus', () => {
      expect(computeStageAvailableSpace(base).trayLift).toBe(0);
      expect(computeStageAvailableSpace({ ...base, sheet: 'adjust' }).trayLift).toBe(0);
      expect(computeStageAvailableSpace({ ...base, promptFocused: true }).trayLift).toBe(0);
    });

    it('is keyboardHeight minus safeAreaBottom once the keyboard is up — the tray already reserves safeAreaBottom itself via its own paddingBottom', () => {
      expect(computeStageAvailableSpace({ ...base, keyboardHeight: 300 }).trayLift).toBe(300 - 34);
    });

    it('never goes negative when the keyboard is shorter than the safe-area inset', () => {
      expect(computeStageAvailableSpace({ ...base, keyboardHeight: 10 }).trayLift).toBe(0);
    });

    it("doesn't fold in the sheet's own bottom inset — the tray is hidden, not raised, while a sheet is open", () => {
      const withSheet = computeStageAvailableSpace({ ...base, sheet: 'adjust', keyboardHeight: 100 });
      expect(withSheet.trayLift).toBe(100 - 34);
    });
  });

  describe('bottomInset', () => {
    it('picks up the keyboard chrome, not just the sheet — PhotoStage\'s own frame must shrink to end at the (lifted) tray, or a centred, smaller photo only clears half the keyboard', () => {
      const { bottomInset } = computeStageAvailableSpace({ ...base, keyboardHeight: 300 });
      expect(bottomInset).toBe(300 - 34);
    });

    it('still favours the sheet inset when it is the larger of the two', () => {
      const { bottomInset } = computeStageAvailableSpace({ ...base, sheet: 'adjust', keyboardHeight: 50 });
      expect(bottomInset).toBe(336);
    });

    it('equals trayLift whenever no sheet is open, so the frame and the tray move by the same amount', () => {
      const space = computeStageAvailableSpace({ ...base, keyboardHeight: 300 });
      expect(space.bottomInset).toBe(space.trayLift);
    });
  });

  describe('scrimAmount', () => {
    it('is 0 whenever there is still a comfortable amount of room', () => {
      expect(computeStageAvailableSpace({ ...base, keyboardHeight: 300, promptFocused: true }).scrimAmount).toBe(0);
    });

    it('is 0 exactly at stage.minPhotoHeight', () => {
      // naturalHeight = windowHeight - topChrome(97) - bottomChrome - padV(14); with
      // keyboardHeight 300 (-> bottomInset 266), promptFocused (-> tray 134 + 38)
      // and safeAreaBottom 34, bottomChrome is 472 — so windowHeight 743 lands
      // naturalHeight exactly on 160.
      const space = computeStageAvailableSpace({ ...base, windowHeight: 743, keyboardHeight: 300, promptFocused: true });
      expect(space.maxHeight).toBe(160);
      expect(space.scrimAmount).toBe(0);
    });

    it("is the exact shortfall on a short window, WITHOUT inflating maxHeight to cover it — the photo genuinely shrinks that far, the scrim is what makes that OK", () => {
      const space = computeStageAvailableSpace({ ...base, windowHeight: 702, keyboardHeight: 300, promptFocused: true });
      expect(space.maxHeight).toBe(119); // the chrome's honest answer, not floored
      expect(space.scrimAmount).toBe(41); // 160 - 119
    });

    it('maxHeight is never negative even when chrome exceeds the window — no floor needed for that, just the existing clamp to 0', () => {
      const { maxHeight, scrimAmount } = computeStageAvailableSpace({ ...base, windowHeight: 100, keyboardHeight: 500 });
      expect(maxHeight).toBe(0);
      expect(scrimAmount).toBeGreaterThan(0);
    });
  });
});
