// mobile/src/design/type.ts
//
// React Native differs from CSS in three ways that break a direct port:
// 1. letterSpacing is in points, not em: letter-spacing:.16em at 11.5px is 1.84.
// 2. lineHeight is in points, not a unitless multiplier: line-height:1.4 at 16.5px is 23.1.
// 3. Android adds font padding — every <Text> needs includeFontPadding: false or the
//    box grows 2-3px and every 44px touch-target calculation drifts.
import { Platform, TextStyle } from 'react-native';

/** CSS em tracking -> RN points. tracking(0.16, 11.5) === 1.84 */
export const tracking = (em: number, size: number) => Math.round(em * size * 100) / 100;

/** Every family is a distinct registered face — RN does not synthesise weights. */
export const family = {
  serif: 'InstrumentSerif-Regular',
  sans: 'InstrumentSans-Regular',
  sansMedium: 'InstrumentSans-Medium',
  sansSemi: 'InstrumentSans-SemiBold',
  mono: 'IBMPlexMono-Regular',
  monoMedium: 'IBMPlexMono-Medium',
} as const;

const base: TextStyle = {
  includeFontPadding: false, // Android: mandatory, see above
  ...Platform.select({ android: { textAlignVertical: 'center' as const } }),
};

const serif = (fontSize: number, lineHeight: number, letterSpacing = 0): TextStyle => ({
  ...base,
  fontFamily: family.serif,
  fontSize,
  lineHeight,
  letterSpacing,
});

const sans = (
  fontSize: number,
  lineHeight: number,
  fontFamily: string = family.sans,
  letterSpacing = 0,
): TextStyle => ({ ...base, fontFamily, fontSize, lineHeight, letterSpacing });

const mono = (fontSize: number, em: number, fontFamily: string = family.mono): TextStyle => ({
  ...base,
  fontFamily,
  fontSize,
  lineHeight: Math.round(fontSize * 1.2 * 100) / 100,
  letterSpacing: tracking(em, fontSize),
  textTransform: 'uppercase',
});

export const type = {
  // --- Paywall 5a (Design/design_handoff_paywall_rn § "Type") -------------
  // That handoff specifies the SYSTEM font at its own sizes and weights, not
  // this app's Instrument Serif ramp. Reusing `paywallTitle` (38pt serif)
  // for its 28pt/600 headline made the block ~120pt taller and pushed the
  // plan rows underneath the CTA. Scoped names, so nothing else picks these
  // up by accident — see the matching note on `paywall` in colors.ts.
  pwTitle: sans(28, 30.8, family.sansSemi, tracking(-0.02, 28)),
  pwSubtitle: sans(14, 19.6),
  pwPlanName: sans(16, 20, family.sansSemi),
  pwPrice: sans(18, 22, family.sansSemi),
  pwCredits: sans(12, 16),
  pwPerWeek: sans(11, 14),
  pwCta: sans(18, 22, family.sansSemi),
  pwReassure: sans(12, 16),
  pwLink: sans(13, 17),
  pwBadge: mono(9, 0.1, family.monoMedium),
  pwQuota: mono(11, 0.1),

  // --- Instrument Serif (400 only) ---
  display: serif(47, 44.65, tracking(-0.02, 47)), // Home headline
  adjustValue: serif(44, 44), // the big +24
  paywallTitle: serif(38, 38.76, tracking(-0.015, 38)),
  screenTitle: serif(35, 35), // Projects, Profile
  errorTitle: serif(29, 31.9),
  processingTitle: serif(28, 30.8),
  emptyTitle: serif(27, 30.24),
  planPrice: serif(26, 26),
  importTitle: serif(24, 26.4),
  trayTitle: serif(23, 25.3),
  refineTitle: serif(22, 25.3), // also profile plan
  exportTitle: serif(21, 24.15),

  // --- Instrument Sans ---
  cta: sans(17, 20.4, family.sansSemi, tracking(-0.01, 17)),
  body: sans(16.5, 23.1), // 1.4
  input: sans(16.5, 23.43), // 1.42
  caption: sans(16.5, 22.28), // 1.35, result caption
  row: sans(16, 20.8), // profile rows, tool labels
  /** 16.5pt medium — Template upload's "Add your photo", and the photo
   *  source sheet's option titles. */
  optionTitle: sans(16.5, 21.45, family.sansMedium),
  // Custom TTFs ignore the `fontWeight` style prop — RN only honours it for
  // system fonts or families that expose real weight variants. "Selected
  // bone-100 weight 600" (Step 22's Adjust sheet tabs) means the actual
  // semibold face, not fontWeight:'600' layered on the regular one.
  rowSemi: sans(16, 20.8, family.sansSemi),
  secondary: sans(15.5, 22.48), // 1.45, stage labels
  sheetText: sans(15, 19.5), // Reset / Done / Back
  label: sans(14.5, 18.85),
  projTitle: sans(14.5, 18.13, family.sansMedium), // 1.25
  chip: sans(14, 18.2),
  link: sans(13.5, 17.55),
  fine: sans(13, 16.9),
  planNote: sans(12.5, 16.25),
  legal: sans(11.5, 17.25), // 1.5
  tabLabel: sans(10.5, 13, family.sansMedium),

  // --- IBM Plex Mono (always uppercase + tracking) ---
  creditPill: mono(11.5, 0.16),
  wordmark: mono(11, 0.2),
  procFooter: mono(11, 0.1),
  sectionLabel: mono(10.5, 0.16), // RECENT
  historyMeta: mono(10.5, 0.06),
  versionMeta: mono(10, 0.16), // VERSION 1 OF 2
  groupTitle: mono(10, 0.16, family.monoMedium), // ACCOUNT / ABOUT / FREE PLAN
  adjustParam: mono(10, 0.18), // WARMTH
  projectMeta: mono(10, 0.05), // 3 VERSIONS · TODAY
  cornerTag: mono(9.5, 0.14), // BEFORE / AFTER
  slotTag: mono(9.5, 0.14, family.monoMedium), // REFERENCE / YOUR PHOTO
  costTag: mono(11, 0, family.monoMedium), // the "20" beside "4K image"
  versionChip: mono(9.5, 0.1), // AREA SELECTED, SOON
  bestValue: mono(9, 0.08, family.monoMedium),
  projBadge: mono(9, 0), // V3
  railTag: mono(8, 0), // ORG / V1 / V2
} as const;

// The design README's "nothing on a phone screen is below 12.5px" is false — the
// prototype has on-device text at 8, 9, 9.5, 10, 10.5, 11 and 11.5px (every mono
// structural label above). Correct reading: no sans/body text below 12.5px; mono
// structural labels run 8-11.5px. See plan/03-design-system.md §Decisions for the
// Dynamic Type policy this implies (maxFontSizeMultiplier applied by this ramp,
// per ADR-003 row 17 — not left to each caller).
