// mobile/src/design/profile/tokens.ts
//
// Design/design_handoff_profile's "Tokens used", and its type sizes, scoped
// to the Profile / Account surfaces the way SignInEmailScreen scopes the
// sign-in sheet's: most of these (the header gradient's stops, the card and
// sheet creams, the tinted icon tiles, #B8412F) are drawn nowhere else.
import type { TextStyle } from 'react-native';
import { family, tracking } from '../type';

export const P = {
  paper: '#F5F2ED',
  card: '#FFFDFA',
  sheet: '#FBF8F4',
  /** The panel an action sheet's cards sit on — a shade under `sheet`, so
   *  the cards read as cards. */
  sheetTray: '#ECE6DE',
  ink: '#1A1815',
  ink56: 'rgba(26,24,21,0.56)',
  ink50: 'rgba(26,24,21,0.5)',
  ink45: 'rgba(26,24,21,0.45)',
  ink42: 'rgba(26,24,21,0.42)',
  ink35: 'rgba(26,24,21,0.35)',
  ink15: 'rgba(26,24,21,0.15)',
  ink14: 'rgba(26,24,21,0.14)',
  hairline: 'rgba(26,24,21,0.07)',
  ember: '#C25A2E',
  peach: '#EFA27A',
  blush: '#F6DCC9',
  apricot: '#F3CFB5',
  danger: '#B8412F',
  dangerInk: '#FFF6F4',
  bone: '#F7F4EF',
  bone75: 'rgba(247,244,239,0.75)',
  bone55: 'rgba(247,244,239,0.55)',
  bone16: 'rgba(247,244,239,0.16)',
  bone08: 'rgba(247,244,239,0.08)',
  bone05: 'rgba(247,244,239,0.05)',
  emberInk: '#FFF7F2',
  initials: '#FBE9DD',
  avatarFill: ['#2A2320', '#4A2E22'] as const,
  /** The conic ring, approximated as a diagonal sweep (RN has no conic
   *  gradient outside Skia): ember at the lower left, fading to blush. */
  ring: ['#C25A2E', '#EFA27A', '#F6DCC9'] as const,
  ringInner: '#F7E6DA',
  badgeBorder: '#F6E3D6',
  frost: 'rgba(255,255,255,0.55)',
  frostPill: 'rgba(255,255,255,0.65)',
  scrim: 'rgba(26,24,21,0.38)',
  /** `0 1px 0 rgba(26,24,21,.04), 0 8px 24px rgba(120,70,40,.06)` */
  cardShadow: '0px 1px 0px rgba(26,24,21,0.04), 0px 8px 24px rgba(120,70,40,0.06)',
  /** Row icon tiles: tint and glyph colour. */
  tile: {
    ember: { bg: 'rgba(194,90,46,0.12)', ink: '#C25A2E' },
    gold: { bg: 'rgba(214,160,60,0.16)', ink: '#A87520' },
    blue: { bg: 'rgba(90,120,160,0.12)', ink: '#4D6A91' },
    green: { bg: 'rgba(80,140,110,0.13)', ink: '#3F7A5E' },
    ink: { bg: 'rgba(26,24,21,0.07)', ink: '#1A1815' },
  },
} as const;

/** The weight each face stands for, stated as well as the face: the app
 *  does not bundle Instrument Sans yet, and without an explicit weight an
 *  unknown family falls back to the system font at 400 — every 600 title
 *  drew as body text. With the face bundled, the weight agrees with it. */
const WEIGHT: Record<string, TextStyle['fontWeight']> = {
  [family.sansMedium]: '500',
  [family.sansSemi]: '600',
};

const t = (fontSize: number, fontFamily: string, extra: TextStyle = {}): TextStyle => ({
  fontFamily,
  fontSize,
  ...(WEIGHT[fontFamily] ? { fontWeight: WEIGHT[fontFamily] } : {}),
  includeFontPadding: false,
  ...extra,
});

export const PT = {
  navTitle: t(17, family.sansSemi),
  name: t(26, family.sansMedium, { letterSpacing: tracking(-0.015, 26), lineHeight: 31 }),
  email: t(14.5, family.sans, { lineHeight: 19 }),
  body: t(14.5, family.sans, { lineHeight: 21 }),
  pill: t(14, family.sans),
  mono: t(11, family.mono, { letterSpacing: tracking(0.16, 11), lineHeight: 13 }),
  planLabel: t(11, family.mono, { letterSpacing: tracking(0.18, 11), lineHeight: 13 }),
  credits: t(40, family.sansMedium, { letterSpacing: tracking(-0.02, 40), lineHeight: 42 }),
  creditsUnit: t(17, family.sans),
  creditsHint: t(14, family.sans),
  cardButton: t(15.5, family.sansMedium),
  cardButtonQuiet: t(15.5, family.sans),
  row: t(16.5, family.sans),
  rowValue: t(15, family.sans),
  sheetTitle: t(17, family.sansSemi),
  optionTitle: t(16.5, family.sans),
  optionSub: t(13, family.sans),
  badge: t(13, family.sans),
  cancel: t(17, family.sansSemi),
  button: t(16.5, family.sansMedium),
  guestButton: t(16, family.sansMedium),
  guestButtonQuiet: t(16, family.sans),
  confirmTitle: t(18, family.sansSemi),
  note: t(12.5, family.sans, { lineHeight: 18.75 }),
  deleteLink: t(15, family.sans),
  deleteBody: t(15, family.sans, { lineHeight: 22.5 }),
  deleteNote: t(13, family.sans, { lineHeight: 19.5 }),
  deletePrompt: t(14, family.sans),
  deleteInput: t(17, family.sans, { letterSpacing: tracking(0.12, 17) }),
  deleteButton: t(17, family.sansMedium),
  keep: t(16, family.sans),
  footer: t(11, family.mono, { letterSpacing: tracking(0.14, 11) }),
} as const;
