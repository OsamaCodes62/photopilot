// mobile/src/ai/failureInjection.ts
//
// No code path in the design's prototype ever reaches the error screen, so
// without deliberate injection it is unreachable on a device without a
// rebuild. Magic tokens in the verbatim prompt reach it on demand. __DEV__
// gates all of it off in a release build. See plan/05-milestone-1.md Step 14.
import type { AiFailureKind } from './types';

const FAILURE_TOKENS: Record<string, AiFailureKind> = {
  '#fail-timeout': 'timeout',
  '#fail-safety': 'rejected',
};

const SLOW_TOKEN = '#slow';

export interface MagicInjection {
  failure: AiFailureKind | null;
  slow: boolean;
}

const NONE: MagicInjection = { failure: null, slow: false };

export function detectMagicInjection(prompt: string): MagicInjection {
  if (!__DEV__) return NONE;
  let failure: AiFailureKind | null = null;
  for (const token of Object.keys(FAILURE_TOKENS)) {
    if (prompt.includes(token)) {
      failure = FAILURE_TOKENS[token];
      break;
    }
  }
  return { failure, slow: prompt.includes(SLOW_TOKEN) };
}
