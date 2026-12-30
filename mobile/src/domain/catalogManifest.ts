// mobile/src/domain/catalogManifest.ts
//
// The template shelf as published (scripts/publish-templates.js writes it to a
// private bucket; the backend's `GET /v1/templates/catalog` hands it to an
// attested device with a short-lived signed `url` on every picture;
// state/styleCatalogStore.ts reads it). Pure — no I/O, no React (ADR-003 C1).
// plan/19-gcs-template-cdn.md has the design.
//
// A few templates are bundled so the app is never empty on a first launch
// without network; every other template, and every later change to any of
// them, arrives through this manifest. Once one is loaded it is the authority
// for what Home shows: its categories, and the templates in each, replace the
// bundled ones. (Version 1 was one flat list; it still reads, as a single
// "Start here" category.)
//
// Published data is untrusted. A malformed manifest is rejected whole; a bad
// STYLE inside a good one is skipped, so one broken template never hides the
// rest of the shelf.
import type { Category, CategoryLayout, Style } from './styleCatalog';
import type { TemplateSegment, TemplateSpec } from './templates';
import { validateSpec } from './templates';
import { missingCapabilities } from './templateInputs';

export const MANIFEST_SCHEMA_VERSION = 2;
export const SHELF_ID = 'start-here';
export const TRENDING_ID = 'trending';
const TRENDING_NAME = 'Trending';
const SHELF_NAME = 'Start here';
const LAYOUTS: readonly CategoryLayout[] = ['scroller', 'wide', 'compare', 'grid'];

export interface ManifestAsset {
  /** Relative to the bucket, e.g. `assets/3f2a9c1d7e/post-cull.jpg`. */
  path: string;
  /** Names the downloaded file, so a changed picture is a new download and an
   *  unchanged one is never fetched twice. */
  sha256: string;
  /** A signed link, present only in what the backend returns; expires, so it
   *  is never stored. */
  url?: string;
}

export type ManifestStyle = Omit<Style, 'beforeUri' | 'afterUri' | 'heroUri' | 'exampleUris' | 'variants' | 'template'> & {
  /** Capabilities this template needs (domain/templateInputs.ts). */
  requires?: string[];
  template?: TemplateSpec;
  assets: {
    reference: ManifestAsset;
    /** Card-size copy; the reference is used when absent. */
    card?: ManifestAsset;
    /** Illustration pages after the reference on the detail screen. */
    examples?: ManifestAsset[];
  };
  variants?: ManifestStyle[];
};

export interface ManifestCategory {
  id: string;
  name: string;
  layout: CategoryLayout;
  styles: ManifestStyle[];
}

export interface CatalogManifest {
  schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
  catalogueId: string;
  generatedAt: string;
  /** Home's rows, in display order. */
  categories: ManifestCategory[];
  /** Templates picked for a "Trending" row at the top of Home: a mix from all
   *  the categories, so it reads as recommendations. They also stay in their
   *  own categories. Absent or empty: no such row. */
  trending?: { ids: string[] };
}

/** Every template of the manifest, across its categories. */
export function manifestStyles(manifest: CatalogManifest): ManifestStyle[] {
  return manifest.categories.flatMap((c) => c.styles);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** A path that stays under the bucket's `assets/`: relative, no scheme, no `..`. */
export function isSafePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.startsWith('assets/') &&
    !path.includes('\\') &&
    !path.split('/').some((part) => part === '..' || part === '.' || part === '')
  );
}

const HASH = /^[A-Za-z0-9_-]{4,128}$/;

function validAsset(a: unknown): a is ManifestAsset {
  return (
    isRecord(a) &&
    isSafePath(a.path) &&
    typeof a.sha256 === 'string' &&
    HASH.test(a.sha256) &&
    (a.url === undefined || typeof a.url === 'string')
  );
}

function validSegment(s: unknown, inOptional: boolean): s is TemplateSegment {
  if (!isRecord(s)) return false;
  switch (s.kind) {
    case 'text':
      return typeof s.text === 'string';
    case 'image':
      return !inOptional && (s.role === 'photo' || s.role === 'ref' || s.role === 'partner');
    case 'blank':
      return (
        typeof s.key === 'string' &&
        s.key.length > 0 &&
        typeof s.placeholder === 'string' &&
        typeof s.defaultValue === 'string'
      );
    case 'list':
      return typeof s.key === 'string' && s.key.length > 0 && typeof s.placeholder === 'string';
    case 'optional':
      return (
        !inOptional &&
        typeof s.key === 'string' &&
        Array.isArray(s.segments) &&
        s.segments.every((c) => validSegment(c, true))
      );
    default:
      return false;
  }
}

function validTemplate(t: unknown): t is TemplateSpec {
  if (!isRecord(t) || typeof t.generatingStep !== 'string' || !isRecord(t.copy)) return false;
  if (!Array.isArray(t.ideas) || t.ideas.length === 0) return false;
  const ideas = t.ideas.every(
    (idea) =>
      isRecord(idea) &&
      typeof idea.label === 'string' &&
      typeof idea.isTemplate === 'boolean' &&
      Array.isArray(idea.segments) &&
      idea.segments.every((s) => validSegment(s, false))
  );
  if (!ideas) return false;
  if (t.inputs !== undefined && !(Array.isArray(t.inputs) && t.inputs.every((i) => isRecord(i) && typeof i.key === 'string' && typeof i.kind === 'string'))) {
    return false;
  }
  // Everything the publish script checks, checked again here: a template that
  // would crash a screen is skipped rather than shown.
  try {
    return validateSpec(t as unknown as TemplateSpec, undefined).length === 0;
  } catch {
    // A shape the checks themselves cannot read (a choice with no options, a
    // list with no max): that template is skipped, not the whole catalogue.
    return false;
  }
}

function validStyle(s: unknown, depth: number, seen: Set<string>): s is ManifestStyle {
  if (!isRecord(s)) return false;
  if (typeof s.id !== 'string' || !s.id || seen.has(s.id)) return false;
  if (typeof s.name !== 'string' || typeof s.description !== 'string' || typeof s.prompt !== 'string') return false;
  if (typeof s.creditCost !== 'number' || typeof s.pro !== 'boolean') return false;
  if (s.requires !== undefined && !(Array.isArray(s.requires) && s.requires.every((r) => typeof r === 'string'))) return false;
  // An app that cannot render what the template needs does not show it.
  if (missingCapabilities(s.requires as string[] | undefined).length > 0) return false;
  if (s.template !== undefined && !validTemplate(s.template)) return false;
  // Tags only add where a template is shown: a malformed list is dropped, not the template.
  if (s.tags !== undefined && !(Array.isArray(s.tags) && s.tags.every((t) => typeof t === 'string' && t.length > 0))) delete s.tags;
  const assets = s.assets;
  if (!isRecord(assets) || !validAsset(assets.reference)) return false;
  if (assets.card !== undefined && !validAsset(assets.card)) return false;
  if (assets.examples !== undefined && !(Array.isArray(assets.examples) && assets.examples.every(validAsset))) return false;
  seen.add(s.id);
  if (s.variants !== undefined) {
    // One level of nesting, as in the app's own catalogue.
    if (depth > 0 || !Array.isArray(s.variants)) return false;
    const kept = s.variants.filter((v) => validStyle(v, depth + 1, seen));
    s.variants = kept;
  }
  return true;
}

/** The manifest with only its usable categories and styles, or `null` when it
 *  is not a manifest at all (or nothing in it is usable). A bad template, or a
 *  category left with none, is dropped rather than failing the rest. */
export function parseManifest(json: unknown): CatalogManifest | null {
  if (!isRecord(json) || (json.schemaVersion !== 1 && json.schemaVersion !== 2)) return null;
  if (typeof json.catalogueId !== 'string' || typeof json.generatedAt !== 'string') return null;
  let raw: unknown[];
  if (Array.isArray(json.categories)) raw = json.categories;
  else if (Array.isArray(json.styles)) raw = [{ id: SHELF_ID, name: SHELF_NAME, layout: 'scroller', styles: json.styles }];
  else return null;
  const seen = new Set<string>();
  const categories: ManifestCategory[] = [];
  for (const c of raw) {
    if (!isRecord(c) || typeof c.id !== 'string' || typeof c.name !== 'string' || !Array.isArray(c.styles)) continue;
    if (categories.some((k) => k.id === c.id)) continue;
    const layout = LAYOUTS.includes(c.layout as CategoryLayout) ? (c.layout as CategoryLayout) : 'scroller';
    const styles = c.styles.filter((s) => validStyle(s, 0, seen)) as ManifestStyle[];
    // A category with no templates of its own is kept: templates tagged into it
    // fill it (applyManifest drops it when nothing ends up in it). One whose
    // templates all failed validation is dropped.
    if (styles.length > 0 || c.styles.length === 0) categories.push({ id: c.id, name: c.name, layout, styles });
  }
  if (!categories.some((c) => c.styles.length > 0)) return null;
  const { styles: _flat, trending: rawTrending, ...rest } = json;
  const picked = isRecord(rawTrending) && Array.isArray(rawTrending.ids) ? rawTrending.ids : [];
  const ids = [...new Set(picked.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  return {
    ...(rest as unknown as CatalogManifest),
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    categories,
    ...(ids.length > 0 ? { trending: { ids } } : {}),
  };
}

/** Every asset the manifest names, each once, in the order a phone should
 *  fetch them: cards (so Home fills in), then references, then examples. */
export function assetsInDownloadOrder(manifest: CatalogManifest): ManifestAsset[] {
  const cards: ManifestAsset[] = [];
  const references: ManifestAsset[] = [];
  const examples: ManifestAsset[] = [];
  const walk = (s: ManifestStyle) => {
    if (s.assets.card) cards.push(s.assets.card);
    references.push(s.assets.reference);
    examples.push(...(s.assets.examples ?? []));
    s.variants?.forEach(walk);
  };
  manifestStyles(manifest).forEach(walk);
  const seen = new Set<string>();
  return [...cards, ...references, ...examples].filter((a) => {
    if (seen.has(a.sha256)) return false;
    seen.add(a.sha256);
    return true;
  });
}

/** What a phone fetches first: the card pictures only, so Home fills in
 *  quickly. The large pictures follow in the background
 *  (`detailAssetsInDownloadOrder`), and a template that is opened or used gets
 *  its own at once (the store's `ensureReference`). */
export function cardsInDownloadOrder(manifest: CatalogManifest): ManifestAsset[] {
  const cards: ManifestAsset[] = [];
  const walk = (s: ManifestStyle) => {
    if (s.assets.card) cards.push(s.assets.card);
    s.variants?.forEach(walk);
  };
  // The Trending row is the first thing on Home, so its cards come first.
  const all = manifestStyles(manifest);
  const picked = new Set(manifest.trending?.ids ?? []);
  all.filter((s) => picked.has(s.id)).sort((a, b) => manifest.trending!.ids.indexOf(a.id) - manifest.trending!.ids.indexOf(b.id)).forEach(walk);
  all.forEach(walk);
  const seen = new Set<string>();
  return cards.filter((a) => {
    if (seen.has(a.sha256)) return false;
    seen.add(a.sha256);
    return true;
  });
}

/** The large pictures, fetched after every card is in: references, then
 *  examples, each once, in shelf order. */
export function detailAssetsInDownloadOrder(manifest: CatalogManifest): ManifestAsset[] {
  const references: ManifestAsset[] = [];
  const examples: ManifestAsset[] = [];
  const walk = (s: ManifestStyle) => {
    references.push(s.assets.reference);
    examples.push(...(s.assets.examples ?? []));
    s.variants?.forEach(walk);
  };
  manifestStyles(manifest).forEach(walk);
  const cardHashes = new Set(cardsInDownloadOrder(manifest).map((a) => a.sha256));
  const seen = new Set<string>();
  return [...references, ...examples].filter((a) => {
    if (cardHashes.has(a.sha256) || seen.has(a.sha256)) return false;
    seen.add(a.sha256);
    return true;
  });
}

/** Where a style's pictures are, as the app sees them. Anything may be null:
 *  not downloaded yet, and nothing bundled to fall back on. */
export interface AssetResolver {
  /** The card picture, as a local file or bundled image. */
  card(style: ManifestStyle): string | null;
  /** The reference: a local file, or failing that something displayable. */
  reference(style: ManifestStyle): string | null;
  /** Illustration pages that are available. */
  examples(style: ManifestStyle): string[];
}

function toStyle(m: ManifestStyle, resolve: AssetResolver): Style | null {
  const { assets: _assets, variants, requires: _requires, ...rest } = m;
  const afterUri = resolve.card(m);
  // No card yet and nothing bundled: it waits, rather than show a placeholder.
  if (afterUri === null) return null;
  const heroUri = resolve.reference(m);
  const kept = variants?.map((v) => toStyle(v, resolve)).filter((v): v is Style => v !== null);
  return {
    ...rest,
    beforeUri: null,
    afterUri,
    heroUri,
    exampleUris: resolve.examples(m),
    ...(kept && kept.length > 0 ? { variants: kept } : {}),
  };
}

/** A template appears in its own category and in every other category its
 *  tags name (after that category's own templates, in shelf order). A tag for
 *  a category that does not exist is ignored, and a category left with nothing
 *  is dropped. */
export function withTagged(own: Category[]): Category[] {
  const known = new Set(own.map((c) => c.id));
  const taggedInto = new Map<string, Style[]>();
  for (const c of own) {
    for (const s of c.styles) {
      for (const tag of new Set(s.tags ?? [])) {
        if (tag === c.id || !known.has(tag)) continue;
        taggedInto.set(tag, [...(taggedInto.get(tag) ?? []), s]);
      }
    }
  }
  return own
    .map((c) => ({ ...c, styles: [...c.styles, ...(taggedInto.get(c.id) ?? [])] }))
    .filter((c) => c.styles.length > 0);
}

/** Home's rows: the manifest's categories, each with the templates that can be
 *  drawn right now (one waiting for its picture is left out, and a category
 *  with nothing drawable yet is not shown). */
export function applyManifest(manifest: CatalogManifest, resolve: AssetResolver): Category[] {
  const own = manifest.categories.map(({ id, name, layout, styles }) => ({
    id,
    name,
    layout,
    styles: styles.map((s) => toStyle(s, resolve)).filter((s): s is Style => s !== null),
  }));
  const categories = withTagged(own);
  // The Trending row: the picked templates, in the picked order, that have a
  // card to show yet. A template whose picture is still on its way is left
  // out for now rather than shown empty; one that no longer exists is skipped.
  const byId = new Map(categories.flatMap((c) => c.styles).map((s) => [s.id, s] as const));
  const trending = (manifest.trending?.ids ?? []).map((id) => byId.get(id)).filter((s): s is Style => s !== undefined);
  if (trending.length === 0) return categories;
  return [{ id: TRENDING_ID, name: TRENDING_NAME, layout: 'scroller', styles: trending }, ...categories];
}

/** A copy safe to keep on disk: the links expire, so none is stored. */
export function withoutUrls(manifest: CatalogManifest): CatalogManifest {
  const strip = (s: ManifestStyle): ManifestStyle => {
    const clean = (a: ManifestAsset): ManifestAsset => ({ path: a.path, sha256: a.sha256 });
    return {
      ...s,
      assets: {
        reference: clean(s.assets.reference),
        ...(s.assets.card ? { card: clean(s.assets.card) } : {}),
        ...(s.assets.examples ? { examples: s.assets.examples.map(clean) } : {}),
      },
      ...(s.variants ? { variants: s.variants.map(strip) } : {}),
    };
  };
  return { ...manifest, categories: manifest.categories.map((c) => ({ ...c, styles: c.styles.map(strip) })) };
}

/** File name for a downloaded asset: its hash plus the original extension. */
export function localFileName(asset: ManifestAsset): string {
  const dot = asset.path.lastIndexOf('.');
  const ext = dot > asset.path.lastIndexOf('/') ? asset.path.slice(dot + 1).toLowerCase() : 'bin';
  return `${asset.sha256}.${/^[a-z0-9]{1,5}$/.test(ext) ? ext : 'bin'}`;
}
