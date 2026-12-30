// mobile/src/imaging/stageLayout.ts
//
// Step 19 (hard piece 3). PhotoLab's src/ui/layout/useEditorLayout.ts
// computes canvas height by SUBTRACTING fixed chrome constants — every one
// of its six numbers is wrong for PhotoPilot (TOP_BAR_HEIGHT 52,
// HISTORY_HEIGHT 56, TOOLBAR_HEIGHT 64, PANEL_HEIGHT_RATIO 0.26,
// MIN_CANVAS_HEIGHT 180). The hook *shape* is right — react to window size,
// subtract chrome — so it's kept; only the numbers change, to PhotoPilot's
// own six: the safe-area top inset, stage padding 14/22px (design/layout.ts's
// `stage` tokens), and the sheet insets. The design_handoff README states
// the sheet inset two different ways two paragraphs apart ("~320px", then
// "336px Adjust, 320px More tools") — the code is authoritative: Adjust is
// 336, per stage.padBottomAdjust.
import { stage, TRAY_BASE_HEIGHT } from '../design/layout';
import type { SheetKind } from '../sheets/types';

// Header bar height (GlassButton size 44 in Editor header)
export const HEADER_BAR_HEIGHT = 44;

// Relative padding between the header bar bottom and the canvas (5-6px per spec)
export const CANVAS_TOP_PADDING = 6;

// Total top inset below safeAreaTop: 44px header bar + 6px padding to canvas = 50px
export const TOP_INSET = HEADER_BAR_HEIGHT + CANVAS_TOP_PADDING;

// null means no sheet is open. Of the seven real sheets (sheets/types.ts),
// only adjust/advanced change this number — the other five (and null) fall
// through to the default.
export type StageSheet = SheetKind | null;

export function stagePadBottom(sheet: StageSheet): number {
  if (sheet === 'adjust') return stage.padBottomAdjust; // 336
  if (sheet === 'advanced') return stage.padBottomAdvanced; // 320
  return stage.padBottomDefault; // 4
}

export interface StageAvailableSpaceInput {
  windowWidth: number;
  windowHeight: number;
  safeAreaTop: number;
  safeAreaBottom: number;
  /** 0 when hidden. A positive magnitude, not react-native-keyboard-
   *  controller's translateY-style negative convention — see
   *  useStageLayout.ts, which reads this from useKeyboardState. Also 0 with
   *  a hardware keyboard attached (Simulator's "Connect Hardware Keyboard",
   *  a physical keyboard paired to a device) UNLESS the OS is showing its
   *  thin QuickType/shortcuts bar above it — that bar still fires a
   *  same-shaped keyboard-frame event with its own (much smaller) height,
   *  so it flows through this exact same number with no special-casing. */
  keyboardHeight: number;
  sheet: StageSheet;
  /** A sheet and the keyboard don't coexist in practice (typing a prompt
   *  precludes an open sheet), but the two chrome numbers are still taken
   *  as a max rather than assumed mutually exclusive. Also feeds an instant,
   *  keyboardHeight-independent nudge (stage.promptGrow) — see bottomChrome
   *  below — for the beat between focus firing and the keyboard's own
   *  height arriving. */
  promptFocused: boolean;
  /** The tray's MEASURED height, excluding the bottom safe-area inset, when
   *  its content is not the fixed tool row + prompt field — the guided
   *  template composer (features/template-editor), whose sentence wraps to
   *  as many lines as the template has and whose attachments tray opens
   *  inside it. Replaces TRAY_BASE_HEIGHT and the focus nudge: a measured
   *  height already includes whatever grew. */
  trayHeight?: number;
}

export interface StageAvailableSpace {
  maxWidth: number;
  /** The photo's complete vertical budget — the SINGLE source of truth for
   *  it. PhotoStage used to second-guess this by measuring its own frame
   *  and taking the smaller of the two, because this number left the tray's
   *  height out and so ran ~330px too generous. That measurement was taken
   *  on a view whose height was itself mid-animation, so it had to be
   *  debounced past the animation (duration.sheet + 80), which meant the
   *  photo held a wrong, too-large size for the best part of a second after
   *  the keyboard had finished opening and then snapped down to its real
   *  one. With `trayChrome` folded in below, this is the honest number on
   *  the very first render after focus, and PhotoStage animates to it once.
   *  Do not reintroduce a measured second opinion: fix the terms here. */
  maxHeight: number;
  /** `maxHeight` for this same window with nothing open — no sheet, no
   *  keyboard, prompt unfocused. The LARGEST the photo ever gets here, and
   *  therefore the size PhotoStage lays out and paints at, once: every
   *  smaller state is expressed as a scale of it rather than a new layout
   *  (see PhotoStage.tsx's header for why that distinction is the whole
   *  ballgame). Depends only on the window and the insets, so it is stable
   *  across every sheet/keyboard/focus transition — which is exactly the
   *  property that makes it usable as a render size. */
  restingMaxHeight: number;
  /** The larger of the sheet inset and the keyboard chrome — the part of
   *  `maxHeight`'s subtraction that the keyboard/sheet is responsible for,
   *  reported separately because it is the number that has to agree with
   *  `trayLift` (see its own doc) for the stage and the tray to end up at
   *  the same edge.
   *
   *  It used to also be a prop: PhotoStage applied it as an animated
   *  marginBottom, shrinking its own frame so that a CENTRED photo would
   *  end up above the keyboard. That is gone with the centring. A frame
   *  whose height animates makes the photo's POSITION a function of that
   *  animation, on a different clock from the resize itself, so every
   *  shrink also slid the photo up the screen; and because the frame's
   *  height was being rewritten from the UI thread on every frame of it,
   *  the box's own layout animation was cancelled as fast as it started.
   *  PhotoStage now pins the photo to the top (`styles.frame`) and morphs
   *  only its size, so nothing needs an animated margin. */
  bottomInset: number;
  /** Feeds PhotoStage's own `topInset` prop: safeAreaTop + 44px header bar +
   *  6px relative padding to canvas (TOP_INSET = 50px). Positions the canvas
   *  consistently 5-6px below the header bar on both iOS and Android. */
  topInset: number;
  /** How far EditorScreen's prompt tray must translate upward (negative Y)
   *  to clear the software keyboard: 0 while it's hidden, else
   *  `keyboardHeight - safeAreaBottom`. Without this the tray — title,
   *  field, chips, Generate — sits exactly where it always does, at the
   *  bottom of a screen whose height iOS never actually shrinks for the
   *  keyboard, so the keyboard simply overlays and hides all of it; only
   *  the photo above it was ever kept clear (via maxHeight, below).
   *  Subtracting safeAreaBottom rather than the raw keyboard height avoids
   *  double-counting: the tray's own `paddingBottom` already reserves that
   *  inset for the no-keyboard case, and a home-indicator gap re-added on
   *  top of the keyboard would just be dead space between the two. Always
   *  equal to `bottomInset` except while a sheet is open (the tray is
   *  `display: none` then, so its own lift is moot). */
  trayLift: number;
  /** How many px short of `stage.minPhotoHeight` (a "reasonable" photo size)
   *  the real, honestly-computed chrome leaves once focused — 0 whenever
   *  there's still a comfortable amount of room. This is a pure SIGNAL, not
   *  a floor: maxHeight above is never inflated past what's actually
   *  available (doing that would force the photo bigger than PhotoStage's
   *  own frame, which — centered, no overflow clip — would spill it up
   *  behind the header just as readily as down behind the tray). Instead,
   *  once this is positive, EditorScreen dims the (legitimately small)
   *  photo with a black scrim rather than fighting for a few more pixels —
   *  a small device's real constraint is that there just isn't room for a
   *  comfortably-sized photo AND the tray AND the keyboard at once, and
   *  making the photo recede visually is the honest way to give the field
   *  the space it needs. */
  scrimAmount: number;
}

export function computeStageAvailableSpace(input: StageAvailableSpaceInput): StageAvailableSpace {
  const { windowWidth, windowHeight, safeAreaTop, safeAreaBottom, keyboardHeight, sheet, promptFocused, trayHeight } = input;

  const topChrome = safeAreaTop + TOP_INSET;
  const sheetInset = stagePadBottom(sheet);
  const keyboardChrome = keyboardHeight > 0 ? Math.max(0, keyboardHeight - safeAreaBottom) : 0;
  const bottomInset = Math.max(sheetInset, keyboardChrome);
  const focusChrome = promptFocused ? stage.promptGrow : 0;
  // The prompt tray is a REAL, in-flow sibling below the stage
  // (EditorScreen.tsx), so its own height comes out of the photo's budget
  // like any other chrome — it is not covered by `bottomInset` (that number
  // is the frame's margin BELOW the tray's own slot). Leaving it out was
  // this function's one dishonest term, and the reason PhotoStage used to
  // need a second, measured opinion of the same number; see this file's
  // `maxHeight` doc and PhotoStage.tsx's own header for what that cost.
  // While a sheet is open the tray is `display: none`, so it costs nothing
  // and only the sheet inset counts.
  const trayChrome = sheet ? 0 : trayHeight ?? TRAY_BASE_HEIGHT + focusChrome;
  const bottomChrome = bottomInset + trayChrome + safeAreaBottom;

  const maxWidth = windowWidth - stage.padH * 2;
  const naturalHeight = windowHeight - topChrome - bottomChrome - stage.padV;
  const maxHeight = Math.max(naturalHeight, 0);
  const scrimAmount = Math.max(0, stage.minPhotoHeight - naturalHeight);

  // The same sum with every transient piece of chrome at rest.
  const restingBottomChrome = stage.padBottomDefault + (trayHeight ?? TRAY_BASE_HEIGHT) + safeAreaBottom;
  const restingMaxHeight = Math.max(windowHeight - topChrome - restingBottomChrome - stage.padV, 0);

  return {
    maxWidth,
    maxHeight,
    restingMaxHeight,
    bottomInset,
    topInset: topChrome,
    trayLift: keyboardChrome,
    scrimAmount,
  };
}
