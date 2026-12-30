import { detectMagicInjection } from '../failureInjection';

describe('detectMagicInjection', () => {
  const originalDev = (globalThis as { __DEV__?: boolean }).__DEV__;
  afterEach(() => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = originalDev;
  });

  it('#fail-timeout maps to a timeout failure', () => {
    expect(detectMagicInjection('warm this up #fail-timeout').failure).toBe('timeout');
  });

  it('#fail-safety maps to a rejected failure', () => {
    expect(detectMagicInjection('remove the person #fail-safety').failure).toBe('rejected');
  });

  it('#slow sets slow without failing the job', () => {
    const result = detectMagicInjection('make it golden hour #slow');
    expect(result.failure).toBeNull();
    expect(result.slow).toBe(true);
  });

  it('an ordinary prompt injects nothing', () => {
    expect(detectMagicInjection('Turn the grey sky into golden hour')).toEqual({
      failure: null,
      slow: false,
    });
  });

  it('is gated off entirely outside __DEV__', () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    expect(detectMagicInjection('#fail-timeout #slow')).toEqual({ failure: null, slow: false });
  });
});
