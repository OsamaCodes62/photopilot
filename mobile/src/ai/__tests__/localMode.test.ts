// mobile/src/ai/__tests__/localMode.test.ts
//
// The env surface that selects local-vs-production and turns traffic capture
// on. These are the switches a developer actually flips, so the defaults —
// what happens when a variable is absent, empty or misspelled — are the part
// worth pinning down.
import { captureEnabled, runDirName } from '../trafficCapture';
import { localResultSetting } from '../localResult';

describe('captureEnabled', () => {
  it('follows __DEV__ when the variable is absent', () => {
    // Jest runs with __DEV__ true, which is the development default.
    expect(captureEnabled({})).toBe(true);
  });

  it('treats an empty value as absent rather than as false', () => {
    // `EXPO_PUBLIC_CAPTURE_TRAFFIC=` in a .env file is a variable someone
    // commented out badly, not a decision to disable capture.
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: '' })).toBe(true);
  });

  it('accepts 1 and true, case-insensitively', () => {
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: '1' })).toBe(true);
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: 'true' })).toBe(true);
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: 'TRUE' })).toBe(true);
  });

  it('is off for anything else, so a typo fails closed rather than filling the disk', () => {
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: '0' })).toBe(false);
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: 'false' })).toBe(false);
    expect(captureEnabled({ EXPO_PUBLIC_CAPTURE_TRAFFIC: 'yes' })).toBe(false);
  });
});

describe('localResultSetting', () => {
  it('is null when unset or blank — the provider then derives a result from the source', () => {
    expect(localResultSetting({})).toBeNull();
    expect(localResultSetting({ EXPO_PUBLIC_LOCAL_RESULT_IMAGE: '' })).toBeNull();
    expect(localResultSetting({ EXPO_PUBLIC_LOCAL_RESULT_IMAGE: '   ' })).toBeNull();
  });

  it('trims, because a .env value picks up trailing whitespace silently', () => {
    expect(localResultSetting({ EXPO_PUBLIC_LOCAL_RESULT_IMAGE: ' /tmp/canned.jpg ' })).toBe(
      '/tmp/canned.jpg'
    );
  });
});

describe('runDirName', () => {
  it('is sortable and free of characters a shell or another filesystem would fight', () => {
    const name = runDirName(Date.parse('2026-09-13T19:42:07.881Z'), 'abcdef0123456789');
    expect(name).toBe('2026-09-13T19-42-07-881Z__abcdef01');
    expect(name).not.toMatch(/[:.\s/]/);
  });

  it('sorts chronologically as a plain string, so `ls` shows runs in order', () => {
    const first = runDirName(Date.parse('2026-09-13T19:42:07.881Z'), 'aaaaaaaa');
    const later = runDirName(Date.parse('2026-09-13T19:42:08.002Z'), 'bbbbbbbb');
    expect([later, first].sort()).toEqual([first, later]);
  });
});
