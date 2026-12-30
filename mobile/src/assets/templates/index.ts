// mobile/src/assets/templates/index.ts
//
// Bundled template reference images, keyed by style id. Kept out of
// domain/styleCatalog.ts so that file stays pure data: a `require` of an
// image is a bundler asset, and state/styleCatalogStore.ts is what turns it
// into a local file uri (it has to be a real file — the reference is
// uploaded at generate time like any other attached photo, see
// ai/httpProvider.ts).
//
// Sources: Design/design_handoff_template_upload_flow/assets/ref-*-sm.jpg.
export const TEMPLATE_REFERENCE_ASSETS: Record<string, number> = {
  'fluted-glass': require('../../../assets/templates/fluted-glass.jpg'),
  'character-swap': require('../../../assets/templates/character-swap.jpg'),
  'post-cull': require('../../../assets/templates/post-cull.jpg'),
  'marked-up': require('../../../assets/templates/marked-up.jpg'),
  'my-space': require('../../../assets/templates/my-space.jpg'),
  'hamster-y2k': require('../../../assets/templates/hamster-y2k.jpg'),
  'rainbow-portrait': require('../../../assets/templates/rainbow-portrait.jpg'),
  'one-percent': require('../../../assets/templates/one-percent.jpg'),
  'french-afternoon': require('../../../assets/templates/french-afternoon.jpg'),
  'sketch-journal': require('../../../assets/templates/sketch-journal.jpg'),
  'paper-doll': require('../../../assets/templates/paper-doll.jpg'),
  'crayon-canyon': require('../../../assets/templates/crayon-canyon.jpg'),
  'sketchbook-adoration': require('../../../assets/templates/sketchbook-adoration.jpg'),
  'chrome-stars': require('../../../assets/templates/chrome-stars.jpg'),
  'big-head': require('../../../assets/templates/big-head.jpg'),
  'skyline-perch': require('../../../assets/templates/skyline-perch.jpg'),
  'grad-tungtung': require('../../../assets/templates/grad-tungtung.jpg'),
  'soft-film': require('../../../assets/templates/soft-film.jpg'),
  'photo-stack': require('../../../assets/templates/photo-stack.jpg'),
  'retro-badge': require('../../../assets/templates/retro-badge.jpg'),
  'rooftop-banner': require('../../../assets/templates/rooftop-banner.jpg'),
  // A variant of 'rooftop-banner' (domain/styleCatalog.ts `variants`) — its
  // own template, so its own reference, not an example.
  'rooftop-banner-2': require('../../../assets/templates/rooftop-banner-2.jpg'),
  'trainer-card': require('../../../assets/templates/trainer-card.jpg'),
  'profile-breakout': require('../../../assets/templates/profile-breakout.jpg'),
};

/** The same pictures at card size (450x600 WebP, assets/templates/cards/),
 *  for Home's and Category detail's gallery cards. A card is at most ~169pt
 *  wide, and decoding the 898x1200 reference for it cost ~4x the pixels and
 *  memory on every cold start; the full reference is still what the detail
 *  screen pages through and what is uploaded with an edit. */
export const TEMPLATE_CARD_ASSETS: Record<string, number> = {
  'fluted-glass': require('../../../assets/templates/cards/fluted-glass.webp'),
  'character-swap': require('../../../assets/templates/cards/character-swap.webp'),
  'post-cull': require('../../../assets/templates/cards/post-cull.webp'),
  'marked-up': require('../../../assets/templates/cards/marked-up.webp'),
  'my-space': require('../../../assets/templates/cards/my-space.webp'),
  'hamster-y2k': require('../../../assets/templates/cards/hamster-y2k.webp'),
  'rainbow-portrait': require('../../../assets/templates/cards/rainbow-portrait.webp'),
  'one-percent': require('../../../assets/templates/cards/one-percent.webp'),
  'french-afternoon': require('../../../assets/templates/cards/french-afternoon.webp'),
  'sketch-journal': require('../../../assets/templates/cards/sketch-journal.webp'),
  'paper-doll': require('../../../assets/templates/cards/paper-doll.webp'),
  'crayon-canyon': require('../../../assets/templates/cards/crayon-canyon.webp'),
  'sketchbook-adoration': require('../../../assets/templates/cards/sketchbook-adoration.webp'),
  'chrome-stars': require('../../../assets/templates/cards/chrome-stars.webp'),
  'big-head': require('../../../assets/templates/cards/big-head.webp'),
  'skyline-perch': require('../../../assets/templates/cards/skyline-perch.webp'),
  'grad-tungtung': require('../../../assets/templates/cards/grad-tungtung.webp'),
  'soft-film': require('../../../assets/templates/cards/soft-film.webp'),
  'photo-stack': require('../../../assets/templates/cards/photo-stack.webp'),
  'retro-badge': require('../../../assets/templates/cards/retro-badge.webp'),
  'rooftop-banner': require('../../../assets/templates/cards/rooftop-banner.webp'),
  'rooftop-banner-2': require('../../../assets/templates/cards/rooftop-banner-2.webp'),
  'trainer-card': require('../../../assets/templates/cards/trainer-card.webp'),
  'profile-breakout': require('../../../assets/templates/cards/profile-breakout.webp'),
};

/** Extra examples of what a template makes, shown after its own reference on
 *  the style detail screen. Keyed by the same style id; a style with one
 *  reference simply has no entry. The FIRST image a template shows is always
 *  `TEMPLATE_REFERENCE_ASSETS`' — that is the one actually attached to the
 *  edit, and these are illustration only. */
export const TEMPLATE_EXAMPLE_ASSETS: Record<string, number[]> = {
  'paper-doll': [require('../../../assets/templates/paper-doll-2.jpg')],
  'skyline-perch': [require('../../../assets/templates/skyline-perch-2.jpg')],
};
