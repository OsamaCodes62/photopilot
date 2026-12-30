// mobile/src/domain/types.ts
//
// Pure data — no React, no Zustand, no Skia, no `uuid` import — so this file is
// unit-testable without a native runtime. See plan/04-data-model.md §2 (the
// canonical source; note it says `mobile/src/core/model/types.ts`, a path
// ADR-003 §C1 supersedes in favour of `domain/`).
//
// Path per ADR-003, fields per 04-data-model.md — the more complete,
// forward-compatible schema (it already stubs remoteId/syncState/provenance
// for Milestone 2/3) rather than 05-milestone-1.md Step 11's simplified sketch.

export const SCHEMA_VERSION = 1;

// ---------------------------------------------------------------- adjustments

/** The design's nine parameters, in the design's own integer units.
 *  PhotoPilot.dc.html:789-793 — eight at ±100, sharpness 0..100. The UI renders
 *  these numbers verbatim at 44px serif ("+24"), so the store holds them as-is
 *  and converts only at the render boundary — see src/domain/adjustAdapter.ts. */
export interface Adjustments {
  brightness: number; // -100..100
  contrast: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  saturation: number; // -100..100
  vibrance: number; // -100..100
  warmth: number; // -100..100
  tint: number; // -100..100
  sharpness: number; //    0..100
}

export const NEUTRAL_ADJUSTMENTS: Readonly<Adjustments> = Object.freeze({
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  warmth: 0,
  tint: 0,
  sharpness: 0,
});

/** Factory, not a shared const — PhotoLab's DEFAULT_* factory idiom is the reason
 *  its nested defaults are never accidentally aliased. Keep it. */
export function neutralAdjustments(): Adjustments {
  return { ...NEUTRAL_ADJUSTMENTS };
}

// ------------------------------------------------------------------- geometry

/** Fractions of the SOURCE image, 0..1. Never display pixels. */
export interface NormalisedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Geometry {
  rotate: 0 | 90 | 180 | 270; // design §9: "Rotate really rotates the stage 90°"
  flipH: boolean;
  flipV: boolean; // mirrors top-to-bottom, independent of flipH — both can be on at once
  crop: NormalisedRect | null;
}

export function neutralGeometry(): Geometry {
  return { rotate: 0, flipH: false, flipV: false, crop: null };
}

// -------------------------------------------------------------------- version

export type VersionKind = 'original' | 'ai_edit';
export type SyncState = 'local' | 'uploading' | 'synced';

/** Everything the client is allowed to know about how a version was made.
 *  There is deliberately NO model name, provider name, interaction id, seed,
 *  thinking level or token count. The design's rule — "The AI model,
 *  parameters, seeds and prompts-as-technology are never surfaced" — is
 *  enforced by the type, not by discipline. The server keeps those fields. */
export interface VersionProvenance {
  readonly requestId: string; // our own idempotency key
  readonly promptVersion: string; // server-side prompt template version
  readonly latencyMs: number;
  readonly creditCost: number; // 0 for a refunded or free generation
}

export interface VersionTemplate {
  readonly styleId: string;
  readonly name: string;
  /** The user's photo plus every reference that was sent. */
  readonly imageCount: number;
}

export interface ImageVersion {
  readonly id: string; // uuid v4, stable forever
  readonly kind: VersionKind;
  /** Linear today. Non-null for every version except index 0. This is the
   *  seam that makes branching a UI change rather than a data migration. */
  readonly parentId: string | null;

  /** Paths are RELATIVE to the project directory. Never absolute. iOS rewrites
   *  the app container UUID on update and restore, so a stored
   *  file:///var/mobile/Containers/Data/Application/<uuid>/... is dead after the
   *  next App Store update. */
  readonly path: string; // 'original.jpg' | 'versions/<id>.jpg'
  readonly thumbPath: string; // 'derived/<id>.thumb.jpg'
  readonly cardPath: string; // 'derived/<id>.card.jpg'
  /** 'derived/<id>.stage.jpg' — the RENDERING tier (ADR-003 §C6 A1).
   *  Optional because versions written before that amendment have no stage
   *  file and their project.json has no key; `stagePathOrFull` resolves
   *  those to the original, which is correct and merely slower. Never read
   *  by Save, Share or Export — those read `path`. */
  readonly stagePath?: string;

  readonly width: number;
  readonly height: number;
  readonly byteSize: number;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly createdAt: number;

  /** The user's own prompt sentence. Empty string for the original — the UI
   *  substitutes "Original photo" so the copy lives in the UI, not the data. */
  readonly label: string;
  readonly hadMask: boolean;
  readonly provenance: VersionProvenance | null; // null for 'original'
  /** Set when a template made this version, so Result can show the
   *  template row (Design/design_handoff_template_upload_flow 1q). Optional:
   *  absent on every version written before templates existed. */
  readonly template?: VersionTemplate;

  /** Soft-delete. Set by truncation; cleared by nothing. The only mutable
   *  field on a version — everything else is readonly by construction. */
  prunedAt: number | null;

  remoteId: string | null;
  syncState: SyncState;
}

// -------------------------------------------------------------------- project

export interface SourceMeta {
  readonly width: number;
  readonly height: number;
  readonly importedAt: number;
  readonly origin: 'library' | 'camera';
}

export interface Project {
  readonly schemaVersion: number;
  readonly id: string;
  title: string;
  readonly createdAt: number;
  updatedAt: number;

  readonly source: SourceMeta;

  /** Ordered. versions[0].kind is invariantly 'original'. */
  versions: ImageVersion[];
  activeVersionIndex: number;

  /** ONE per project, composed live over whichever version is shown. Not one
   *  per version — brighten V2, tap back to V1, V1 is also brighter. That is
   *  the design's own specified behaviour, not an implementation shortcut. */
  adjustments: Adjustments;
  geometry: Geometry;

  remoteId: string | null;
}

// ------------------------------------------------------------------- the index

export interface ProjectSummary {
  readonly id: string;
  title: string;
  /** relative to <documents>/photopilot/ */
  dir: string;
  coverVersionId: string;
  coverCardPath: string;
  /** Edits only — excludes the original. Drives both the "V3" badge and the
   *  "3 VERSIONS · TODAY" meta line, and matches the design's own header
   *  formula VERSION vIdx OF versions.length - 1. */
  editCount: number;
  bytesOnDisk: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectIndex {
  schemaVersion: number;
  updatedAt: number;
  projects: ProjectSummary[]; // newest first
}

// ---------------------------------------------------------------------- masks

/** Transient. Constructed on brush-down, consumed by the generation request,
 *  discarded on completion or cancellation. Never written to disk, never put in
 *  a Zustand store that persists, never sent to the version chain. */
export interface MaskStroke {
  pts: [number, number][]; // normalised 0..1 against the DISPLAYED stage
  r: number; // 0.07 | 0.13 | 0.22 of stage WIDTH
  erase: boolean;
}

/** The stage is fit inside a clamped-aspect box (ADR-003 §C3), so normalised-to-
 *  display is NOT normalised-to-source whenever the photo's own aspect differs
 *  from the box. Carry the transform with the strokes or the mask lands in the
 *  wrong place on every photo that is not exactly the stage's aspect. */
export interface DisplayToSourceTransform {
  offsetX: number; // source px
  offsetY: number; // source px
  scale: number; // display px -> source px
}

export interface MaskSpec {
  strokes: MaskStroke[];
  transform: DisplayToSourceTransform;
}
