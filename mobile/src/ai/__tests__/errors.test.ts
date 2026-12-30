// mobile/src/ai/__tests__/errors.test.ts
import {
  AiServiceError,
  isAiFailure,
  mapCategoryToKind,
  mapCategoryToRetryable,
  mapNetworkError,
  parseApiError,
  createTimeoutError,
  createCancelledError,
  USER_FACING_MESSAGES,
} from '../errors';

describe('AI error mapping and classes', () => {
  it('maps standard backend categories to fixed design copy and failure kinds', () => {
    expect(mapCategoryToKind('invalid_request')).toBe('rejected');
    expect(mapCategoryToRetryable('invalid_request')).toBe(false);

    expect(mapCategoryToKind('unauthorized')).toBe('server');
    expect(mapCategoryToRetryable('unauthorized')).toBe(true);

    expect(mapCategoryToKind('no_credits')).toBe('quota');
    expect(mapCategoryToRetryable('no_credits')).toBe(false);

    expect(mapCategoryToKind('rate_limited')).toBe('rate_limited');
    expect(mapCategoryToRetryable('rate_limited')).toBe(true);

    expect(mapCategoryToKind('content_blocked')).toBe('rejected');
    expect(mapCategoryToRetryable('content_blocked')).toBe(false);

    expect(mapCategoryToKind('provider_timeout')).toBe('timeout');
    expect(mapCategoryToRetryable('provider_timeout')).toBe(true);

    expect(mapCategoryToKind('provider_unavailable')).toBe('server');
    expect(mapCategoryToRetryable('provider_unavailable')).toBe(true);

    expect(mapCategoryToKind('internal')).toBe('server');
    expect(mapCategoryToRetryable('internal')).toBe(true);
  });

  it('never outputs raw server strings or provider IDs to user message', () => {
    const errorBody = {
      category: 'invalid_request',
      message: 'Gemini 3.1 flash provider failed with 400 Bad Request',
      request_id: '01JBQ7XYZ',
      retryable: false,
      credit: 'not_consumed',
    };

    const parsed = parseApiError({ error: errorBody }, 400);
    expect(parsed.message).toBe(USER_FACING_MESSAGES.invalid_request);
    expect(parsed.message).not.toContain('Gemini');
    expect(parsed.requestId).toBe('01JBQ7XYZ');
    expect(parsed.creditConsumed).toBe(false);
    expect(parsed.retryable).toBe(false);
  });

  it('implements the AiFailure contract', () => {
    const error = new AiServiceError({
      kind: 'quota',
      message: USER_FACING_MESSAGES.no_credits,
      creditConsumed: false,
      retryable: false,
      category: 'no_credits',
    });

    expect(isAiFailure(error)).toBe(true);
    expect(error.toAiFailure()).toEqual({
      kind: 'quota',
      message: USER_FACING_MESSAGES.no_credits,
      creditConsumed: false,
      retryable: false,
    });
  });

  it('maps network failures to offline kind with retryable=true', () => {
    const netErr = new Error('Network request failed');
    const mapped = mapNetworkError(netErr);

    expect(mapped.kind).toBe('offline');
    expect(mapped.message).toBe("You're offline. Check your connection and try again.");
    expect(mapped.retryable).toBe(true);
    expect(mapped.creditConsumed).toBe(false);
  });

  it('creates timeout and cancelled errors with expected properties', () => {
    const timeout = createTimeoutError();
    expect(timeout.kind).toBe('timeout');
    expect(timeout.message).toBe('This is taking too long. Please try again.');
    expect(timeout.retryable).toBe(true);

    const cancelled = createCancelledError();
    expect(cancelled.kind).toBe('cancelled');
    expect(cancelled.message).toBe('Edit cancelled.');
    expect(cancelled.retryable).toBe(false);
  });
});
