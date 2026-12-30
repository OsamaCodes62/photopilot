// mobile/src/ai/mockService.ts
//
// Milestone 1's whole "backend", and the app's local end-to-end mode. There
// is no server, no network call, no Gemini — this simulates the enqueue+poll
// round trip the M2 HTTP client implements against the real API, behind the
// exact same AiEditService shape, so swapping this out is a constructor
// change, not a rewrite. See plan/02-architecture.md's provider table and
// ADR-003 row 3.
//
// What it "returns" is localResult.ts's business, not this file's: with
// EXPO_PUBLIC_LOCAL_RESULT_IMAGE set it hands back that one canned image
// whatever was sent (the useful mode for testing the flow end to end —
// see that file), and without it a warm-graded render of the source. Either
// way the timing, the stage transitions and the failure injections below are
// the same, because those are what the flow is actually being tested on.
//
// Every request and response that passes through here is written to disk when
// capture is on — see trafficCapture.ts. That is applied in service.ts as a
// decorator, so it covers this provider and the HTTP one identically.
import type { AiEditService, AiFailure, AiFailureKind, EditJob, EditOutcome, EditRequest, JobStatus } from './types';
import { mockDelayMs } from './determinism';
import { detectMagicInjection } from './failureInjection';
import { loadLocalResult } from './localResult';
import { EDIT_CREDIT_COST } from '../commerce/pricing';

const STAGE_DWELL_MS = 550;

const RETRYABLE: Record<AiFailureKind, boolean> = {
  offline: true,
  timeout: true,
  rate_limited: true,
  quota: false,
  rejected: false,
  server: true,
  cancelled: false,
};

function typedFailure(kind: AiFailureKind, message: string): AiFailure {
  return { kind, message, creditConsumed: false, retryable: RETRYABLE[kind] };
}

function magicFailureMessage(kind: AiFailureKind): string {
  if (kind === 'timeout') return 'This is taking too long. Please try again.';
  if (kind === 'rejected') return "That request couldn't be completed. Try describing the edit differently.";
  return 'Something went wrong. Please try again.';
}

interface Job {
  status: JobStatus;
  stage: 0 | 1 | 2;
  outcome: EditOutcome | null;
  failure: AiFailure | null;
  timers: ReturnType<typeof setTimeout>[];
}

function clearTimers(job: Job): void {
  for (const t of job.timers) clearTimeout(t);
  job.timers = [];
}

function failJob(job: Job, failure: AiFailure): void {
  clearTimers(job);
  job.status = 'failed';
  job.failure = failure;
}

/** A fresh service owns its own job map and its own mock credit ledger — two
 *  independent editors in the same process (tests, mainly) never share
 *  state. Wiring a single instance into the app is the caller's job (Step
 *  29), not this module's. */
export function createMockAiEditService(): AiEditService {
  const jobs = new Map<string, Job>();
  let credits: number = EDIT_CREDIT_COST.standard; // matches the first-launch free tier

  function requireJob(editId: string): Job {
    const job = jobs.get(editId);
    if (!job) throw typedFailure('server', 'Unknown edit id.');
    return job;
  }

  return {
    async submit(req: EditRequest, signal: AbortSignal): Promise<EditJob> {
      const creditCost =
        req.quality === 'high' ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard;
      if (credits < creditCost) throw typedFailure('quota', 'Not enough credits.');
      const editId = req.idempotencyKey;
      const job: Job = { status: 'queued', stage: 0, outcome: null, failure: null, timers: [] };
      jobs.set(editId, job);

      if (signal.aborted) {
        failJob(job, typedFailure('cancelled', 'Cancelled before it started.'));
        return { editId, status: job.status, pollAfterMs: 0 };
      }
      signal.addEventListener('abort', () => failJob(job, typedFailure('cancelled', 'Cancelled.')), {
        once: true,
      });

      const injection = detectMagicInjection(req.prompt);
      const totalDelayMs = mockDelayMs(editId) * (injection.slow ? 3 : 1);
      const stageDelayMs = Math.max(STAGE_DWELL_MS, totalDelayMs / 3);

      job.status = 'running';

      const t1 = setTimeout(() => {
        if (job.status === 'running') job.stage = 1;
      }, stageDelayMs);
      const t2 = setTimeout(() => {
        if (job.status === 'running') job.stage = 2;
      }, stageDelayMs * 2);
      const t3 = setTimeout(async () => {
        if (job.status !== 'running') return;
        if (injection.failure) {
          failJob(job, typedFailure(injection.failure, magicFailureMessage(injection.failure)));
          return;
        }
        try {
          const rendered = await loadLocalResult(req.imageUri);
          if (job.status !== 'running') return; // cancelled while rendering
          credits = Math.max(0, credits - creditCost);
          clearTimers(job);
          job.status = 'succeeded';
          job.outcome = {
            versionId: editId,
            imageUrl: rendered.uri,
            width: rendered.width,
            height: rendered.height,
            bytes: 0,
            creditsRemaining: credits,
            // The mock mints no real remote entity — see EditOutcome's doc.
            versionRemoteId: null,
          };
        } catch {
          failJob(job, typedFailure('server', 'The mock provider failed to render a result.'));
        }
      }, totalDelayMs);
      job.timers = [t1, t2, t3];

      return { editId, status: 'running', stage: 0, pollAfterMs: 200 };
    },

    async poll(editId: string, signal: AbortSignal): Promise<EditJob> {
      const job = requireJob(editId);
      if (signal.aborted && job.status === 'running') {
        failJob(job, typedFailure('cancelled', 'Cancelled.'));
      }
      return {
        editId,
        status: job.status,
        stage: job.status === 'queued' ? undefined : job.stage,
        pollAfterMs: 400,
      };
    },

    async result(editId: string): Promise<EditOutcome> {
      const job = requireJob(editId);
      if (job.status === 'failed') throw job.failure ?? typedFailure('server', 'Unknown failure.');
      if (job.status !== 'succeeded' || !job.outcome) {
        throw typedFailure('server', 'Result requested before the job finished.');
      }
      return job.outcome;
    },

    async cancel(editId: string): Promise<void> {
      const job = jobs.get(editId);
      if (!job || job.status === 'succeeded' || job.status === 'failed') return;
      failJob(job, typedFailure('cancelled', 'Cancelled.'));
    },
  };
}
