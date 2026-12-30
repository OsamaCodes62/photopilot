import { hashSeed, mockDelayMs } from '../determinism';

describe('hashSeed', () => {
  it('is deterministic for the same input', () => {
    expect(hashSeed('req-123')).toBe(hashSeed('req-123'));
  });

  it('differs across different inputs (no accidental collision on these fixtures)', () => {
    expect(hashSeed('req-123')).not.toBe(hashSeed('req-124'));
  });
});

describe('mockDelayMs', () => {
  it('the same requestId (and speed) always produces the same delay — a retry waits the same amount of time', () => {
    expect(mockDelayMs('req-abc', 1.0)).toBe(mockDelayMs('req-abc', 1.0));
  });

  it('stays within uniform(1.5, 4.0)s scaled by speed', () => {
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const delay = mockDelayMs(id, 1.0);
      expect(delay).toBeGreaterThanOrEqual(1500);
      expect(delay).toBeLessThanOrEqual(4000);
    }
  });

  it('speed scales the delay linearly, so CI (0.02x) runs fast', () => {
    const device = mockDelayMs('req-ci', 1.0);
    const ci = mockDelayMs('req-ci', 0.02);
    expect(ci).toBeCloseTo(device * 0.02, 0);
  });
});
