// The real Android attestation: a classic Play Integrity token bound to the
// server's challenge nonce, or null whenever one cannot be had.
import { Platform } from 'react-native';

const mockAvailable = jest.fn();
const mockRequest = jest.fn();

jest.mock('react-native-google-play-integrity', () => ({
  __esModule: true,
  default: {
    isPlayIntegrityAvailable: (...args: unknown[]) => mockAvailable(...args),
    requestIntegrityToken: (...args: unknown[]) => mockRequest(...args),
  },
}));

import { requestPlayIntegrityToken } from '../playIntegrity';

describe('requestPlayIntegrityToken', () => {
  let os: jest.ReplaceProperty<typeof Platform.OS>;

  beforeEach(() => {
    mockAvailable.mockReset().mockResolvedValue(true);
    mockRequest.mockReset().mockResolvedValue('header.key.iv.cipher.tag');
    os = jest.replaceProperty(Platform, 'OS', 'android');
  });

  afterEach(() => os.restore());

  it('asks Play for a classic token bound to the challenge nonce', async () => {
    await expect(requestPlayIntegrityToken('nonce_abc-123')).resolves.toBe(
      'header.key.iv.cipher.tag',
    );
    // The nonce must reach Play untouched: the server compares the token's
    // nonce to the challenge string exactly. The project number is the one
    // linked to the app in the Play Console.
    expect(mockRequest).toHaveBeenCalledWith('nonce_abc-123', '000000000000');
  });

  it('never asks on iOS', async () => {
    os.restore();
    os = jest.replaceProperty(Platform, 'OS', 'ios');
    await expect(requestPlayIntegrityToken('nonce')).resolves.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('returns null without a nonce', async () => {
    await expect(requestPlayIntegrityToken('')).resolves.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('returns null when Play Integrity is not available on the device', async () => {
    mockAvailable.mockResolvedValue(false);
    await expect(requestPlayIntegrityToken('nonce')).resolves.toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('returns null, not an error, when Play refuses the request', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockRequest.mockRejectedValue(new Error('-3: app not installed from Play'));
    await expect(requestPlayIntegrityToken('nonce')).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('returns null for an empty token', async () => {
    mockRequest.mockResolvedValue('');
    await expect(requestPlayIntegrityToken('nonce')).resolves.toBeNull();
  });
});
