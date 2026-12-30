// mobile/src/ai/capturingService.ts
//
// Wraps any AiEditService so that every generation leaves a readable record
// on disk — request, outgoing image, stage timeline, response, incoming
// image. See trafficCapture.ts for the artifacts and for why this is a
// decorator rather than something built into a provider.
//
// The wrapper is transparent by construction: every method delegates and
// returns the provider's own value, and every capture call is wrapped so a
// capture failure (a full disk, a purged directory) can never turn a working
// generation into a failed one. A debugging aid that can break the thing it
// is observing is not one.
import type { AiEditService, EditJob, EditOutcome, EditRequest } from './types';
import { beginRunCapture, noopCapture, type RunCapture } from './trafficCapture';

/** Fire-and-forget: the capture is I/O on the same thread as a poll loop that
 *  is already timing-sensitive, and nothing downstream reads its result. */
function detach(work: Promise<unknown>): void {
  work.catch(() => undefined);
}

export function withTrafficCapture(
  inner: AiEditService,
  meta: { provider: string; endpoint: string | null }
): AiEditService {
  // Keyed by the id the provider ITSELF returned, not by the request's
  // idempotency key: for the HTTP provider the server mints its own edit id
  // and every later call (poll/result/cancel) arrives with that one. Only the
  // mock provider happens to make the two the same.
  const runs = new Map<string, RunCapture>();
  // Stage transitions repeat on every poll — the provider reports the same
  // stage until it moves on — so only the CHANGES are worth a timeline entry.
  const lastStage = new Map<string, string>();

  function run(editId: string): RunCapture {
    return runs.get(editId) ?? noopCapture();
  }

  return {
    async submit(req: EditRequest, signal: AbortSignal): Promise<EditJob> {
      const startedAt = Date.now();
      let capture: RunCapture;
      try {
        capture = await beginRunCapture(req, { ...meta, startedAt });
      } catch {
        capture = noopCapture();
      }
      try {
        const job = await inner.submit(req, signal);
        runs.set(job.editId, capture);
        capture.stage('submitted', { editId: job.editId, status: job.status });
        return job;
      } catch (error) {
        capture.fail(error);
        throw error;
      }
    },

    async poll(editId: string, signal: AbortSignal): Promise<EditJob> {
      try {
        const job = await inner.poll(editId, signal);
        const key = `${job.status}:${job.stage ?? '-'}`;
        if (lastStage.get(editId) !== key) {
          lastStage.set(editId, key);
          run(editId).stage('poll', { status: job.status, stage: job.stage ?? null });
        }
        return job;
      } catch (error) {
        run(editId).fail(error);
        throw error;
      }
    },

    async result(editId: string, signal: AbortSignal): Promise<EditOutcome> {
      try {
        const outcome = await inner.result(editId, signal);
        detach(
          run(editId)
            .succeed(outcome)
            .finally(() => {
              runs.delete(editId);
              lastStage.delete(editId);
            })
        );
        return outcome;
      } catch (error) {
        run(editId).fail(error);
        runs.delete(editId);
        lastStage.delete(editId);
        throw error;
      }
    },

    async cancel(editId: string): Promise<void> {
      run(editId).stage('cancel');
      try {
        return await inner.cancel(editId);
      } finally {
        runs.delete(editId);
        lastStage.delete(editId);
      }
    },
  };
}
