// mobile/src/ai/httpProvider.ts
//
// Milestone 2 HTTP client provider connecting to PhotoPilot backend REST API.
// Implements AiEditService with poll loop (poll_after_ms), 120s timeout ceiling,
// and AbortController cancellation handling.
// See plan/06-milestone-2-backend.md §6.1-§6.5, §10.1-§10.3.
import type {
  AiEditService,
  EditJob,
  EditOutcome,
  EditRequest,
  JobStatus,
} from './types';
import { SessionManager } from './session';
import { sharedSession } from './sessionInstance';
import { ResultImageCache, resultImageCache } from './cache';
import { AssetUploader } from './upload';
import {
  AiServiceError,
  createCancelledError,
  createTimeoutError,
  mapNetworkError,
  parseApiError,
} from './errors';

const DEFAULT_TIMEOUT_CEILING_MS = 120_000; // 120 seconds ceiling

export interface HttpProviderConfig {
  baseUrl: string;
  session?: SessionManager;
  cache?: ResultImageCache;
  timeoutCeilingMs?: number;
}

interface ServerVersionView {
  id: string;
  parent_version_id?: string | null;
  index?: number;
  kind?: string;
  label?: string;
  has_mask?: boolean;
  width: number;
  height: number;
  byte_size: number;
  created_at?: string;
  url: string;
  thumb_url?: string;
  card_url?: string;
}

interface ServerProjectView {
  id: string;
  versions: ServerVersionView[];
}

interface ServerEditStatusResponse {
  edit_id?: string;
  job_id?: string;
  status: JobStatus | 'cancelled';
  stage?: 0 | 1 | 2;
  poll_after_ms?: number;
  version?: ServerVersionView | null;
  error?: any;
  credits_remaining?: number;
}

interface ActiveJobContext {
  projectId: string;
  sourceVersionId: string;
  startTime: number;
  latestStatus?: ServerEditStatusResponse;
}

export class HttpAiEditService implements AiEditService {
  private baseUrl: string;
  private session: SessionManager;
  private cache: ResultImageCache;
  private timeoutCeilingMs: number;
  private jobs = new Map<string, ActiveJobContext>();

  constructor(config: HttpProviderConfig | string) {
    if (typeof config === 'string') {
      this.baseUrl = config.replace(/\/+$/, '');
      // The single shared `SessionManager` (ai/sessionInstance.ts) when one
      // is configured, so an AI generation/credit-spend call carries the
      // same identity a sign-in or purchase just adopted — not a separately-
      // cached anonymous session that never learns about it (see
      // sessionInstance.ts's module comment). `setBaseUrl` keeps it pointed
      // at whichever backend this provider was actually constructed for,
      // which in production is always the same URL sessionInstance.ts
      // itself resolved.
      this.session = sharedSession ?? new SessionManager({ baseUrl: this.baseUrl });
      this.session.setBaseUrl(this.baseUrl);
      this.cache = resultImageCache;
      this.timeoutCeilingMs = DEFAULT_TIMEOUT_CEILING_MS;
    } else {
      this.baseUrl = config.baseUrl.replace(/\/+$/, '');
      this.session = config.session ?? sharedSession ?? new SessionManager({ baseUrl: this.baseUrl });
      if (!config.session) this.session.setBaseUrl(this.baseUrl);
      this.cache = config.cache ?? resultImageCache;
      this.timeoutCeilingMs = config.timeoutCeilingMs ?? DEFAULT_TIMEOUT_CEILING_MS;
    }
  }

  getSessionManager(): SessionManager {
    return this.session;
  }

  /**
   * Submit an edit request to the backend.
   *
   * The server only ever recognises a `source_version_id` it minted itself.
   * When `req.sourceVersionRemoteId` is null — which the invariant below
   * guarantees can only happen when the source is the project's still-unsynced
   * original — this registers the project server-side first: upload the
   * original's bytes, commit, then `POST /v1/projects`, which auto-creates
   * server version 0 from the committed asset. Every subsequent edit sources
   * from a version the server has already returned an id for (either that
   * original, synced here, or a prior edit's own result — see
   * ProcessingScreen.finish()), so this branch runs at most once per project.
   */
  async submit(req: EditRequest, signal: AbortSignal): Promise<EditJob> {
    if (signal.aborted) {
      throw createCancelledError();
    }

    let sourceVersionId = req.sourceVersionRemoteId;
    let projectRemoteId = req.projectRemoteId;
    let resolvedProjectRemoteId: string | undefined;
    let resolvedSourceVersionRemoteId: string | undefined;

    if (!sourceVersionId) {
      const uploader = new AssetUploader(this.session, this.baseUrl);
      const committed = await uploader.upload({
        uri: req.imageUri,
        mimeType: req.sourceMimeType,
        width: req.sourceWidth,
        height: req.sourceHeight,
        signal,
      });

      let projectResp: Response;
      try {
        projectResp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/projects`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ asset_id: committed.assetId }),
          signal,
        });
      } catch (err) {
        if (err instanceof AiServiceError) throw err;
        throw mapNetworkError(err);
      }
      if (!projectResp.ok) {
        const errJson = await projectResp.json().catch(() => null);
        throw parseApiError(errJson, projectResp.status);
      }

      const projectData: ServerProjectView = await projectResp.json();
      const original = projectData.versions[0];
      if (!original) {
        throw new AiServiceError({
          kind: 'server',
          message: "We couldn't create that edit.",
          retryable: true,
        });
      }

      sourceVersionId = original.id;
      projectRemoteId = projectData.id;
      resolvedProjectRemoteId = projectData.id;
      resolvedSourceVersionRemoteId = original.id;
    }

    if (!projectRemoteId) {
      // Unreachable given the invariant above (a known sourceVersionRemoteId
      // implies the project that owns it was already registered), but typed
      // as a real failure rather than an assertion so a violated invariant
      // fails loudly instead of posting to a malformed URL.
      throw new AiServiceError({
        kind: 'server',
        message: "We couldn't create that edit.",
        retryable: true,
      });
    }

    // Uploaded here rather than in the editor, so a reference photo costs a
    // network round trip only when an edit is actually submitted — and so a
    // retry re-uploads from the same local uris rather than depending on ids
    // cached from the attempt that failed. Sequential on purpose: three is
    // the server's cap, and a phone on a bad connection does better with one
    // upload at a time than three competing for the same pipe.
    const referenceAssetIds: string[] = [];
    if (req.referenceImageUris.length > 0) {
      const referenceUploader = new AssetUploader(this.session, this.baseUrl);
      for (const uri of req.referenceImageUris) {
        const committed = await referenceUploader.upload({ uri, signal });
        referenceAssetIds.push(committed.assetId);
      }
    }

    const payload = {
      source_version_id: sourceVersionId,
      prompt: req.prompt,
      mask: req.mask,
      quality: req.quality,
      reference_asset_ids: referenceAssetIds,
      // Only ever sent when it says something: the server's request schema
      // forbids unknown fields, so a client sending `reference_role: 'style'`
      // to a backend that predates it would fail every ordinary edit.
      ...(req.referenceRole === 'scene' && referenceAssetIds.length > 0 ? { reference_role: 'scene' } : {}),
      // A couple needs both of its references uploaded, or the server refuses it.
      ...(req.referenceRole === 'couple' && referenceAssetIds.length >= 2 ? { reference_role: 'couple' } : {}),
    };

    let resp: Response;
    try {
      // First attempt: POST /v1/projects/:projectId/edits
      resp = await this.session.authenticatedFetch(
        `${this.baseUrl}/v1/projects/${encodeURIComponent(projectRemoteId)}/edits`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': req.idempotencyKey,
          },
          body: JSON.stringify(payload),
          signal,
        }
      );

      // Fallback if projects subroute not used: POST /v1/edits
      if (!resp.ok && resp.status === 404) {
        resp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/edits`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': req.idempotencyKey,
          },
          body: JSON.stringify({
            project_id: projectRemoteId,
            ...payload,
          }),
          signal,
        });
      }
    } catch (err) {
      if (err instanceof AiServiceError) throw err;
      throw mapNetworkError(err);
    }

    if (!resp.ok) {
      const errJson = await resp.json().catch(() => null);
      throw parseApiError(errJson, resp.status);
    }

    const data: ServerEditStatusResponse = await resp.json();
    const editId = data.edit_id || data.job_id || req.idempotencyKey;
    const pollAfterMs = data.poll_after_ms ?? 800;
    const clientStatus: JobStatus = data.status === 'cancelled' ? 'failed' : data.status;

    this.jobs.set(editId, {
      projectId: req.projectId,
      sourceVersionId: req.sourceVersionId,
      startTime: Date.now(),
      latestStatus: data,
    });

    return {
      editId,
      status: clientStatus,
      stage: data.stage ?? 0,
      pollAfterMs,
      ...(resolvedProjectRemoteId ? { resolvedProjectRemoteId } : {}),
      ...(resolvedSourceVersionRemoteId ? { resolvedSourceVersionRemoteId } : {}),
    };
  }

  /**
   * Poll an edit job's current status: GET /v1/edits/:editId.
   * Enforces 120s timeout ceiling.
   */
  async poll(editId: string, signal: AbortSignal): Promise<EditJob> {
    if (signal.aborted) {
      throw createCancelledError();
    }

    let jobCtx = this.jobs.get(editId);
    if (jobCtx && Date.now() - jobCtx.startTime > this.timeoutCeilingMs) {
      this.jobs.delete(editId);
      throw createTimeoutError();
    }

    let resp: Response;
    try {
      resp = await this.session.authenticatedFetch(`${this.baseUrl}/v1/edits/${encodeURIComponent(editId)}`, {
        method: 'GET',
        signal,
      });
    } catch (err) {
      if (err instanceof AiServiceError) throw err;
      throw mapNetworkError(err);
    }

    if (!resp.ok) {
      const errJson = await resp.json().catch(() => null);
      throw parseApiError(errJson, resp.status);
    }

    const data: ServerEditStatusResponse = await resp.json();
    if (!jobCtx) {
      jobCtx = {
        projectId: 'default_project',
        sourceVersionId: '',
        startTime: Date.now(),
        latestStatus: data,
      };
      this.jobs.set(editId, jobCtx);
    } else {
      jobCtx.latestStatus = data;
    }

    if (data.status === 'failed' || data.status === 'cancelled') {
      if (data.error) {
        throw parseApiError({ error: data.error });
      }
      throw new AiServiceError({
        kind: 'server',
        message: "We couldn't create that edit.",
        retryable: true,
      });
    }

    const clientStatus: JobStatus = data.status;
    const pollAfterMs = data.poll_after_ms ?? 1000;

    return {
      editId: data.edit_id || editId,
      status: clientStatus,
      stage: data.stage ?? (data.status === 'succeeded' ? 2 : 1),
      pollAfterMs,
    };
  }

  /**
   * Retrieve the final outcome of a succeeded job, downloading and caching the image locally.
   */
  async result(editId: string, signal: AbortSignal): Promise<EditOutcome> {
    if (signal.aborted) {
      throw createCancelledError();
    }

    const jobCtx = this.jobs.get(editId);
    let statusData = jobCtx?.latestStatus;

    if (!statusData?.version) {
      // Re-fetch edit status
      const editJob = await this.poll(editId, signal);
      if (editJob.status !== 'succeeded') {
        throw new AiServiceError({
          kind: 'server',
          message: "We couldn't create that edit.",
          retryable: true,
        });
      }
      statusData = this.jobs.get(editId)?.latestStatus;
    }

    const version = statusData?.version;
    if (!version || !version.url) {
      throw new AiServiceError({
        kind: 'server',
        message: "We couldn't create that edit.",
        retryable: true,
      });
    }

    const projectId = jobCtx?.projectId || 'default_project';

    // Fetch and cache the resulting image bytes to local document storage
    const cached = await this.cache.fetchAndCache({
      projectId,
      versionId: version.id,
      imageUrl: version.url,
      thumbUrl: version.thumb_url,
      signal,
    });

    const creditsRemaining = statusData?.credits_remaining ?? 0;

    // Clean up job context
    this.jobs.delete(editId);

    return {
      versionId: version.id,
      imageUrl: cached.localImageUri,
      width: version.width,
      height: version.height,
      bytes: cached.bytes || version.byte_size,
      creditsRemaining,
      // A real server id, unlike the mock's — see EditOutcome's doc.
      versionRemoteId: version.id,
    };
  }

  /**
   * Cancel an in-flight edit job: POST /v1/edits/:editId/cancel.
   */
  async cancel(editId: string): Promise<void> {
    this.jobs.delete(editId);
    try {
      await this.session.authenticatedFetch(`${this.baseUrl}/v1/edits/${encodeURIComponent(editId)}/cancel`, {
        method: 'POST',
      });
    } catch {
      // Fire-and-forget; client has already aborted
    }
  }

}

export { HttpAiEditService as HttpProvider };
