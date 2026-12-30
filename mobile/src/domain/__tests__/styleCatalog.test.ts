import { SEED_CATEGORIES, detailPages, findStyle } from '../styleCatalog';
import type { Style } from '../styleCatalog';
import { PHOTO_SLOT, REFERENCE_SLOT, blanksOf, composeText, resolveTemplateSend, slotsUsedBy } from '../templates';

const templated = SEED_CATEGORIES.flatMap((c) => c.styles).filter((s) => s.template);
const byId = (id: string) => findStyle(SEED_CATEGORIES, id)!;

/** The templates whose own sentence swaps the person in and nothing else. */
const CHARACTER_ONLY = [
  'crayon-canyon',
  'sketchbook-adoration',
  'chrome-stars',
  'big-head',
  'skyline-perch',
  'grad-tungtung',
  'soft-film',
];
/** … and the ones where the picture's own text is the user's too. */
const CHARACTER_AND_TEXT = ['photo-stack', 'retro-badge', 'rooftop-banner', 'trainer-card', 'profile-breakout'];

describe('Bundled templates', () => {
  it('swaps the character with no blank to fill in the character-only ones', () => {
    for (const id of CHARACTER_ONLY) {
      const s = byId(id);
      const idea = s.template!.ideas[0];
      expect(idea.isTemplate).toBe(true);
      expect(slotsUsedBy(idea.segments)).toEqual(expect.arrayContaining([PHOTO_SLOT, REFERENCE_SLOT]));
      expect(blanksOf(idea.segments)).toHaveLength(0);
    }
  });

  it('puts the text blank in the template sentence itself, prefilled, in the text ones', () => {
    for (const id of CHARACTER_AND_TEXT) {
      const idea = byId(id).template!.ideas[0];
      expect(slotsUsedBy(idea.segments)).toEqual(expect.arrayContaining([PHOTO_SLOT, REFERENCE_SLOT]));
      const blanks = blanksOf(idea.segments);
      expect(blanks.length).toBeGreaterThan(0);
      // Prefilled, so the default output needs no typing and Send is live.
      for (const b of blanks) expect(b.defaultValue.length).toBeGreaterThan(0);
    }
  });

  it('gives every text blank a few examples for the typewriter placeholder', () => {
    for (const id of CHARACTER_AND_TEXT) {
      const spec = byId(id).template!;
      for (const b of blanksOf(spec.ideas[0].segments)) {
        expect(spec.examples?.[b.key]?.length).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('gives every text template a "Change text" chip sharing the template blank', () => {
    for (const id of CHARACTER_AND_TEXT) {
      const ideas = byId(id).template!.ideas;
      const keys = blanksOf(ideas[0].segments).map((b) => b.key);
      const chip = ideas.find((i) => i.label === 'Change text');
      expect(chip).toBeDefined();
      expect(blanksOf(chip!.segments).map((b) => b.key)).toEqual(keys);
    }
  });

  it('lists every one on the shelf as a scene edit', () => {
    const shelf = templated.map((s) => s.id);
    for (const id of [...CHARACTER_ONLY, ...CHARACTER_AND_TEXT]) {
      expect(shelf).toContain(id);
      expect(byId(id).template!.referenceRole).toBe('scene');
    }
  });
});

describe('Bundled categories', () => {
  it('has no "Start here" category', () => {
    expect(SEED_CATEGORIES.map((c) => c.id)).not.toContain('start-here');
  });

  it('files every template in exactly one visible category, with tags that name real ones', () => {
    const visible = SEED_CATEGORIES.filter((c) => !c.hiddenOnHome);
    const ids = visible.flatMap((c) => c.styles.map((s) => s.id));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.sort()).toEqual(templated.map((s) => s.id).sort());
    const known = new Set(visible.map((c) => c.id));
    for (const s of visible.flatMap((c) => c.styles)) {
      for (const tag of s.tags ?? []) expect(known.has(tag)).toBe(true);
    }
  });
});

describe('Banner drop variants', () => {
  const banner = byId('rooftop-banner');

  it('keeps the text-only page off the shelf but findable by id', () => {
    expect(templated.map((s) => s.id)).not.toContain('rooftop-banner-2');
    expect(byId('rooftop-banner-2').template!.referenceIsPhoto).toBe(true);
  });

  it('edits the reference as Photo 1 and never mentions a second image', () => {
    const spec = byId('rooftop-banner-2').template!;
    for (const idea of spec.ideas) expect(slotsUsedBy(idea.segments)).toEqual([PHOTO_SLOT]);
    const text = composeText(spec.ideas[0].segments, {});
    const sent = resolveTemplateSend(spec, text, { [PHOTO_SLOT]: { uri: 'source' } }, { hasMask: false });
    expect(sent.referenceUris).toEqual([]);
    expect(sent.referenceRole).toBe('style');
    expect(sent.prompt).toMatch(/^In image 1, change the words on the black banner to /);
  });

  it('pages hero, then variants, then examples — each page naming its own style', () => {
    const withUris: Style = {
      ...banner,
      heroUri: 'file://banner.jpg',
      exampleUris: ['file://example.jpg'],
      variants: banner.variants!.map((v) => ({ ...v, heroUri: 'file://banner-2.jpg' })),
    };
    expect(detailPages(withUris).map((p) => [p.uri, p.style.id])).toEqual([
      ['file://banner.jpg', 'rooftop-banner'],
      ['file://banner-2.jpg', 'rooftop-banner-2'],
      ['file://example.jpg', 'rooftop-banner'],
    ]);
  });

  it('skips a page whose image is not there yet', () => {
    expect(detailPages(banner)).toEqual([]);
  });
});
