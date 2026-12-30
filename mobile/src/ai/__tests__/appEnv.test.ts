// mobile/src/ai/__tests__/appEnv.test.ts
import { Platform } from 'react-native';
import { resolveAppEnvPreset } from '../appEnv';

describe('resolveAppEnvPreset', () => {
  const originalOS = Platform.OS;

  // The URL override variables are exercised through the `overrides`
  // parameter below, not through `process.env` — see appEnv.ts's docstring
  // on why a runtime env mutation from inside a test cannot reach a read
  // living in a source module under this Jest config.
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('resolves nothing when unset, so the raw knobs in service.ts keep deciding', () => {
    expect(resolveAppEnvPreset(undefined)).toBeNull();
  });

  it('resolves nothing for an unrecognised value rather than guessing', () => {
    expect(resolveAppEnvPreset('preview')).toBeNull();
  });

  it('testing resolves to the isolated Railway URL', () => {
    expect(resolveAppEnvPreset('testing')).toEqual({
      apiUrl: 'https://api-testing.example.com',
    });
  });

  it('testing honours a custom-domain override', () => {
    expect(
      resolveAppEnvPreset('testing', { testingApiUrl: 'https://test-api.photopilot.app' }),
    ).toEqual({ apiUrl: 'https://test-api.photopilot.app' });
  });

  it('production resolves to the deployed Railway URL', () => {
    expect(resolveAppEnvPreset('production')).toEqual({
      apiUrl: 'https://api.example.com',
    });
  });

  it('production honours an override, for when a custom domain replaces the run.app one', () => {
    expect(
      resolveAppEnvPreset('production', { productionApiUrl: 'https://api.photopilot.app' }),
    ).toEqual({ apiUrl: 'https://api.photopilot.app' });
  });

  it('local defaults to localhost on iOS, where the simulator shares the Mac loopback', () => {
    Platform.OS = 'ios';
    expect(resolveAppEnvPreset('local')).toEqual({ apiUrl: 'http://localhost:8000' });
  });

  it('local defaults to 10.0.2.2 on Android, the emulator-to-host loopback alias', () => {
    Platform.OS = 'android';
    expect(resolveAppEnvPreset('local')).toEqual({ apiUrl: 'http://10.0.2.2:8000' });
  });

  it('local honours an override, for a physical device on the same wifi', () => {
    Platform.OS = 'ios';
    expect(resolveAppEnvPreset('local', { localApiUrl: 'http://192.168.1.42:8000' })).toEqual({
      apiUrl: 'http://192.168.1.42:8000',
    });
  });
});
