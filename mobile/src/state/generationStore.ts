// mobile/src/state/generationStore.ts
//
// Ephemeral by construction. NEVER persisted — a half-finished generation must
// not survive an app restart as a zombie. See plan/02-architecture.md §4.3.
import { create } from 'zustand';
import type { MaskSpec } from '../domain/types';
import type { AiFailure } from '../ai/types';
import type { GenerationQuality } from '../app/routes';

export type GenerationStatus = 'idle' | 'preparing' | 'uploading' | 'generating' | 'saving' | 'error';

interface StartArgs {
  projectId: string;
  sourceVersionId: string;
  prompt: string;
  mask: MaskSpec | null;
  quality: GenerationQuality;
}

interface GenerationState {
  status: GenerationStatus;
  stage: 0 | 1 | 2; // the user-facing stage
  stageEnteredAt: number; // for the minimum-dwell rule

  prompt: string; // the submitted prompt; the editor's own draft is local state
  quality: GenerationQuality;
  maskSpec: MaskSpec | null; // normalised strokes, committed at generate time
  sourceVersionId: string | null;
  editId: string | null; // server job id
  idempotencyKey: string | null; // uuid per attempt; survives retries of the SAME attempt

  abort: AbortController | null;
  error: AiFailure | null;

  start(args: StartArgs): void;
  advance(next: GenerationStatus): void; // the only writer of `stage`
  cancel(): void; // aborts, restores status 'idle'
  fail(e: AiFailure): void;
  reset(): void;
}

const STAGE_BY_STATUS: Partial<Record<GenerationStatus, 0 | 1 | 2>> = {
  preparing: 0,
  uploading: 0,
  generating: 1,
  saving: 2,
};

const initial = {
  status: 'idle' as GenerationStatus,
  stage: 0 as 0 | 1 | 2,
  stageEnteredAt: 0,
  prompt: '',
  quality: 'standard' as GenerationQuality,
  maskSpec: null as MaskSpec | null,
  sourceVersionId: null as string | null,
  editId: null as string | null,
  idempotencyKey: null as string | null,
  abort: null as AbortController | null,
  error: null as AiFailure | null,
};

export const useGenerationStore = create<GenerationState>((set, get) => ({
  ...initial,

  start({ sourceVersionId, prompt, mask, quality }) {
    get().abort?.abort();
    set({
      ...initial,
      status: 'preparing',
      stage: 0,
      stageEnteredAt: Date.now(),
      sourceVersionId,
      prompt,
      quality,
      maskSpec: mask,
      idempotencyKey: `${sourceVersionId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      abort: new AbortController(),
    });
  },

  advance(next) {
    const mapped = STAGE_BY_STATUS[next];
    set({
      status: next,
      stage: mapped ?? get().stage,
      stageEnteredAt: Date.now(),
    });
  },

  cancel() {
    get().abort?.abort();
    set({ ...initial });
  },

  fail(e) {
    set({ status: 'error', error: e });
  },

  reset() {
    set({ ...initial });
  },
}));
