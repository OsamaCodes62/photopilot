// mobile/src/ai/errors.ts
//
// Milestone 2 error mapping and custom error classes.
// See plan/06-milestone-2-backend.md §6.4, §9.3, and §10.2.
// "No codes, no stack, no model names."
// `category` selects the fixed design copy, not something displayed directly.
// `requestId` is opaque and maps to server logs.
import type { AiFailure, AiFailureKind } from './types';

export type BackendErrorCategory =
  | 'invalid_request'
  | 'unauthorized'
  | 'no_credits'
  | 'rate_limited'
  | 'content_blocked'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'internal';

export const USER_FACING_MESSAGES: Record<BackendErrorCategory | 'offline' | 'timeout' | 'cancelled' | 'unknown', string> = {
  invalid_request: "We couldn't complete that request.",
  unauthorized: 'Your session expired. Please try again.',
  no_credits: "You're out of credits.",
  rate_limited: 'Too many requests. Please wait a moment and try again.',
  content_blocked: "We can't edit that photo.",
  provider_timeout: 'This is taking too long. Please try again.',
  provider_unavailable: 'Editing is unavailable right now. Please try again soon.',
  internal: 'Something went wrong. Please try again.',
  offline: "You're offline. Check your connection and try again.",
  timeout: 'This is taking too long. Please try again.',
  cancelled: 'Edit cancelled.',
  unknown: 'Something went wrong. Please try again.',
};

export const CATEGORY_TO_KIND: Record<BackendErrorCategory, AiFailureKind> = {
  invalid_request: 'rejected',
  unauthorized: 'server',
  no_credits: 'quota',
  rate_limited: 'rate_limited',
  content_blocked: 'rejected',
  provider_timeout: 'timeout',
  provider_unavailable: 'server',
  internal: 'server',
};

export const CATEGORY_RETRYABLE: Record<BackendErrorCategory, boolean> = {
  invalid_request: false,
  unauthorized: true,
  no_credits: false,
  rate_limited: true,
  content_blocked: false,
  provider_timeout: true,
  provider_unavailable: true,
  internal: true,
};

export interface RawApiErrorPayload {
  category?: string;
  message?: string;
  request_id?: string;
  retryable?: boolean;
  credit?: 'not_consumed' | 'refunded' | 'consumed';
}

export interface RawApiErrorResponse {
  error?: RawApiErrorPayload;
  detail?: string | RawApiErrorPayload;
}

export class AiServiceError extends Error implements AiFailure {
  readonly kind: AiFailureKind;
  override readonly message: string;
  readonly creditConsumed: boolean;
  readonly retryable: boolean;
  readonly category?: string;
  readonly requestId?: string;
  readonly statusCode?: number;

  constructor(options: {
    kind: AiFailureKind;
    message: string;
    creditConsumed?: boolean;
    retryable?: boolean;
    category?: string;
    requestId?: string;
    statusCode?: number;
    cause?: unknown;
  }) {
    super(options.message);
    this.name = 'AiServiceError';
    this.kind = options.kind;
    this.message = options.message;
    this.creditConsumed = options.creditConsumed ?? false;
    this.retryable = options.retryable ?? false;
    this.category = options.category;
    this.requestId = options.requestId;
    this.statusCode = options.statusCode;
    if (options.cause) {
      (this as any).cause = options.cause;
    }
  }

  toAiFailure(): AiFailure {
    return {
      kind: this.kind,
      message: this.message,
      creditConsumed: this.creditConsumed,
      retryable: this.retryable,
    };
  }
}

export function isAiFailure(value: unknown): value is AiFailure {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    'message' in value &&
    'creditConsumed' in value &&
    'retryable' in value
  );
}

export function mapCategoryToKind(category: string): AiFailureKind {
  if (category in CATEGORY_TO_KIND) {
    return CATEGORY_TO_KIND[category as BackendErrorCategory];
  }
  return 'server';
}

export function mapCategoryToRetryable(category: string): boolean {
  if (category in CATEGORY_RETRYABLE) {
    return CATEGORY_RETRYABLE[category as BackendErrorCategory];
  }
  return true;
}

export function parseApiError(data: unknown, statusCode?: number): AiServiceError {
  let category: string | undefined;
  let requestId: string | undefined;
  let retryable: boolean | undefined;
  let credit: string | undefined;

  if (data && typeof data === 'object') {
    const resp = data as RawApiErrorResponse & RawApiErrorPayload;
    const errorObj = resp.error || (typeof resp.detail === 'object' ? resp.detail : resp);
    if (errorObj && typeof errorObj === 'object') {
      category = errorObj.category;
      requestId = errorObj.request_id;
      retryable = errorObj.retryable;
      credit = errorObj.credit;
    }
  }

  const knownCategory = category && (category in USER_FACING_MESSAGES) ? (category as BackendErrorCategory) : undefined;
  const kind: AiFailureKind = knownCategory ? CATEGORY_TO_KIND[knownCategory] : (statusCode === 402 ? 'quota' : 'server');
  const userMessage = knownCategory ? USER_FACING_MESSAGES[knownCategory] : USER_FACING_MESSAGES.unknown;
  const isRetryable = retryable ?? (knownCategory ? CATEGORY_RETRYABLE[knownCategory] : true);
  const creditConsumed = credit === 'consumed';

  return new AiServiceError({
    kind,
    message: userMessage,
    creditConsumed,
    retryable: isRetryable,
    category,
    requestId,
    statusCode,
  });
}

export function mapNetworkError(err: unknown): AiServiceError {
  if (err instanceof AiServiceError) {
    return err;
  }
  if (err && typeof err === 'object' && (err as any).name === 'AbortError') {
    return new AiServiceError({
      kind: 'cancelled',
      message: USER_FACING_MESSAGES.cancelled,
      creditConsumed: false,
      retryable: false,
    });
  }
  return new AiServiceError({
    kind: 'offline',
    message: USER_FACING_MESSAGES.offline,
    creditConsumed: false,
    retryable: true,
    cause: err,
  });
}

export function createTimeoutError(): AiServiceError {
  return new AiServiceError({
    kind: 'timeout',
    message: USER_FACING_MESSAGES.timeout,
    creditConsumed: false,
    retryable: true,
  });
}

export function createCancelledError(): AiServiceError {
  return new AiServiceError({
    kind: 'cancelled',
    message: USER_FACING_MESSAGES.cancelled,
    creditConsumed: false,
    retryable: false,
  });
}
