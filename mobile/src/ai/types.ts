// mobile/src/ai/types.ts
//
// The client interface knows about PhotoPilot's own backend. It does not know
// Gemini exists. There is no field anywhere in these types for a model id, an
// interaction id, a prompt version, a thinking level, a safety category, or a
// token count. See plan/02-architecture.md §5.1 (canonical) and ADR-003 row 3,
// which supersedes 05-milestone-1.md Step 14's single-call ImageEditRequest
// with an onStage callback — a callback cannot survive a process restart, so
// the shape here is enqueue + poll instead.
import type { MaskSpec } from '../domain/types';
import type { GenerationQuality } from '../app/routes';

export interface EditRequest {
  projectId: string;
  sourceVersionId: string;
  /** local file uri of the source version's pixels — UNADJUSTED. Local
   *  adjustments (brightness/contrast/...) are never baked into what is sent:
   *  sending composited pixels while `adjust` stays live would double-expose
   *  the returned image (baked in AND re-applied as a view layer), and
   *  unfixable because half of it is now pixels. See plan/05-milestone-1.md
   *  Step 29. */
  imageUri: string;
  /** the user's sentence, verbatim, unmodified */
  prompt: string;
  /** High requests the 4K path and costs twice what standard does — see
   *  commerce/pricing.ts's EDIT_CREDIT_COST for the amounts. */
  quality: GenerationQuality;
  /** normalised strokes in PhotoPilot's own vocabulary; null when no mask was
   *  painted. The editor owns the mask — see ADR-002. */
  mask: MaskSpec | null;
  /** Local file uris of the user's reference photographs — "make it look
   *  like this". Ordered as attached; the order reaches the model. Empty for
   *  almost every edit. The HTTP provider uploads each one and sends the
   *  resulting asset ids; the mock provider ignores them. */
  referenceImageUris: string[];
  /** How the references are used — see domain/templates.ts's ReferenceRole.
   *  Omitted (or 'style') for everything but a scene template. */
  referenceRole?: 'style' | 'scene' | 'couple';
  /** stable across retries of the same user action; new on a new attempt */
  idempotencyKey: string;

  /** Milestone 2: server ids already known for this project/version, or null
   *  when neither has ever round-tripped to a real backend. Lets the HTTP
   *  provider tell whether the source version still needs registering (asset
   *  upload + POST /v1/projects) before an edit can be created against it —
   *  the mock provider ignores all three fields below entirely. */
  projectRemoteId: string | null;
  sourceVersionRemoteId: string | null;
  /** The source version's own declared shape — needed only when
   *  sourceVersionRemoteId is null and an upload has to happen. */
  sourceMimeType: 'image/jpeg' | 'image/png';
  sourceWidth: number;
  sourceHeight: number;
}

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

export interface EditJob {
  editId: string;
  status: JobStatus;
  /** 0 | 1 | 2 — the server's honest phase. Absent for 'queued'. */
  stage?: 0 | 1 | 2;
  pollAfterMs: number;

  /** Set only by the HTTP provider, only when submit() just registered the
   *  project and/or source version server-side for the first time — the
   *  caller persists these onto the project/version's own `remoteId`. Absent
   *  (not merely undefined-valued) whenever nothing new was registered. */
  resolvedProjectRemoteId?: string;
  resolvedSourceVersionRemoteId?: string;
}

export interface EditOutcome {
  versionId: string;
  /** signed, short-lived; the client downloads and writes it locally */
  imageUrl: string;
  width: number;
  height: number;
  bytes: number;
  /** authoritative post-generation balance */
  creditsRemaining: number;
  /** The server's id for the newly created version, or null from the mock
   *  provider, which mints no real remote entity — `versionId` above is a
   *  local/cache-key concept for the mock and must not be read as evidence
   *  the version was ever synced. */
  versionRemoteId: string | null;
}

export interface AiEditService {
  submit(req: EditRequest, signal: AbortSignal): Promise<EditJob>;
  poll(editId: string, signal: AbortSignal): Promise<EditJob>;
  result(editId: string, signal: AbortSignal): Promise<EditOutcome>;
  cancel(editId: string): Promise<void>;
}

/** Failure kinds are PhotoPilot's, not the provider's. */
export type AiFailureKind =
  | 'offline'
  | 'timeout'
  | 'rate_limited'
  | 'quota'
  | 'rejected'
  | 'server'
  | 'cancelled';

export interface AiFailure {
  kind: AiFailureKind;
  /** already user-facing. Never a provider string, never a code. */
  message: string;
  creditConsumed: boolean;
  retryable: boolean;
}
