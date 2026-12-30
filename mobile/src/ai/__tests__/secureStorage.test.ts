import AsyncStorage from '@react-native-async-storage/async-storage';
import { DefaultSecureStorage } from '../session';

// A keychain that refuses writes but "deletes" anything, as the simulator's
// does: every value lands in the AsyncStorage fallback.
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => {
    throw new Error('keychain unavailable');
  }),
  setItemAsync: jest.fn(async () => {
    throw new Error('keychain unavailable');
  }),
  deleteItemAsync: jest.fn(async () => undefined),
}));

describe('DefaultSecureStorage', () => {
  beforeEach(() => AsyncStorage.clear());

  it('falls back to AsyncStorage when SecureStore refuses the write', async () => {
    const storage = new DefaultSecureStorage();
    await storage.setItem('photopilot_access_token', 'user_token');
    expect(await storage.getItem('photopilot_access_token')).toBe('user_token');
  });

  it('removes the fallback copy even though the SecureStore delete succeeded', async () => {
    const storage = new DefaultSecureStorage();
    await storage.setItem('photopilot_access_token', 'user_token');
    await storage.setItem('photopilot_user_id', 'user_1');

    await storage.removeItem('photopilot_access_token');
    await storage.removeItem('photopilot_user_id');

    expect(await storage.getItem('photopilot_access_token')).toBeNull();
    expect(await storage.getItem('photopilot_user_id')).toBeNull();
    expect(await AsyncStorage.getItem('photopilot_access_token')).toBeNull();
  });
});
