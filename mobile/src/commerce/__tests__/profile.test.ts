// The profile's round trips (Design/design_handoff_profile), against the
// backend's `GET /v1/me` profile, `PATCH /v1/me/profile` and
// `PUT|DELETE /v1/me/avatar`. The two things worth pinning: a photo is cropped
// to the avatar square BEFORE it leaves the phone, and the new photo is on
// screen while the upload runs, not only after it.
const mockAuthenticatedFetch = jest.fn();
const mockUpload = jest.fn();
const mockManipulate = jest.fn();

jest.mock('../../ai/sessionInstance', () => ({
  sharedSession: { authenticatedFetch: (...args: unknown[]) => mockAuthenticatedFetch(...args) },
  sharedSessionApiUrl: 'https://api.example.test',
}));
jest.mock('../../ai/upload', () => ({
  AssetUploader: jest.fn().mockImplementation(() => ({ upload: (...args: unknown[]) => mockUpload(...args) })),
}));
const mockGetSession = jest.fn();
jest.mock('../supabase', () => ({
  supabase: () => ({ auth: { getSession: (...args: unknown[]) => mockGetSession(...args) } }),
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: (...args: unknown[]) => mockManipulate(...args),
  SaveFormat: { JPEG: 'jpeg' },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  forgetProfile,
  refreshProfile,
  removeAvatar,
  restoreCachedProfile,
  setAvatarFromUri,
  updateName,
} from '../profile';
import { useProfileStore } from '../../state/profileStore';
import { useEntitlementStore } from '../../state/entitlementStore';

function json(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body };
}

const wireProfile = { name: 'Maya Rao', email: 'maya.r@gmail.com', avatar_url: null, avatar_id: null };

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  useProfileStore.setState({ profile: null, pendingAvatarUri: null });
});

describe('refreshProfile', () => {
  it('stores the signed-in profile and the balance from the same response', async () => {
    mockAuthenticatedFetch.mockResolvedValue(
      json({ user_id: 'u1', credits: 189, subscribed: false, profile: wireProfile })
    );

    await refreshProfile();

    expect(useProfileStore.getState().profile).toEqual({
      name: 'Maya Rao',
      email: 'maya.r@gmail.com',
      avatarUrl: null,
      avatarId: null,
    });
    expect(useEntitlementStore.getState().credits).toBe(189);
  });

  it('clears a stale profile for an anonymous caller', async () => {
    useProfileStore.setState({ profile: { name: 'Old', email: null, avatarUrl: null, avatarId: null } });
    mockAuthenticatedFetch.mockResolvedValue(json({ user_id: null, credits: 0, subscribed: false }));

    await refreshProfile();

    expect(useProfileStore.getState().profile).toBeNull();
  });

  // A backend that predates the profile field: the phone's own sign-in
  // still says who this is.
  it('falls back to the Supabase session when the server sends no profile', async () => {
    mockAuthenticatedFetch.mockResolvedValue(json({ user_id: 'u1', credits: 5, subscribed: false }));
    mockGetSession.mockResolvedValue({
      data: { session: { user: { email: 'maya.r@gmail.com', user_metadata: { full_name: 'Maya Rao' } } } },
    });

    await refreshProfile();

    expect(useProfileStore.getState().profile).toEqual({
      name: 'Maya Rao',
      email: 'maya.r@gmail.com',
      avatarUrl: null,
      avatarId: null,
    });
  });

  it('is cached, so the next launch opens on the name', async () => {
    mockAuthenticatedFetch.mockResolvedValue(
      json({ user_id: 'u1', credits: 1, subscribed: false, profile: wireProfile })
    );
    await refreshProfile();
    useProfileStore.setState({ profile: null });

    await restoreCachedProfile();

    expect(useProfileStore.getState().profile?.name).toBe('Maya Rao');

    await forgetProfile();
    useProfileStore.setState({ profile: null });
    await restoreCachedProfile();
    expect(useProfileStore.getState().profile).toBeNull();
  });
});

describe('updateName', () => {
  it('patches the trimmed name and adopts the answer', async () => {
    mockAuthenticatedFetch.mockResolvedValue(json({ ...wireProfile, name: 'M. Rao' }));

    await updateName('  M. Rao ');

    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      '/v1/me/profile',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: 'M. Rao' }) })
    );
    expect(useProfileStore.getState().profile?.name).toBe('M. Rao');
  });

  it('throws the server’s words when it refuses', async () => {
    mockAuthenticatedFetch.mockResolvedValue(json({ error: { message: 'Try again later.' } }, false, 500));

    await expect(updateName('Maya')).rejects.toThrow('Try again later.');
  });
});

describe('setAvatarFromUri', () => {
  beforeEach(() => {
    mockManipulate.mockResolvedValue({ uri: 'file:///square.jpg', width: 512, height: 512 });
    mockUpload.mockResolvedValue({ assetId: 'asset-1', width: 512, height: 512, mimeType: 'image/jpeg' });
    mockAuthenticatedFetch.mockResolvedValue(
      json({ ...wireProfile, avatar_url: 'https://cdn.test/a.jpg', avatar_id: 'av1' })
    );
  });

  it('crops a portrait towards the face, shrinks it, uploads it, and names it the avatar', async () => {
    let pendingDuringUpload: string | null = null;
    mockUpload.mockImplementation(async () => {
      pendingDuringUpload = useProfileStore.getState().pendingAvatarUri;
      return { assetId: 'asset-1', width: 512, height: 512, mimeType: 'image/jpeg' };
    });

    await setAvatarFromUri('file:///result.jpg', { width: 900, height: 1200, bias: 'portrait' });

    const [, actions] = mockManipulate.mock.calls[0];
    expect(actions[0].crop.width).toBe(900);
    expect(actions[0].crop.originY).toBeLessThan(150); // higher than centred
    expect(actions[1]).toEqual({ resize: { width: 512, height: 512 } });
    expect(pendingDuringUpload).toBe('file:///square.jpg');
    expect(mockAuthenticatedFetch).toHaveBeenCalledWith(
      '/v1/me/avatar',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ asset_id: 'asset-1' }) })
    );
    expect(useProfileStore.getState().profile?.avatarId).toBe('av1');
    expect(useProfileStore.getState().pendingAvatarUri).toBeNull();
  });

  it('cuts exactly the window the person framed, after their turn', async () => {
    mockManipulate
      .mockResolvedValueOnce({ uri: 'file:///turned.jpg', width: 1600, height: 1200 })
      .mockResolvedValueOnce({ uri: 'file:///square.jpg', width: 512, height: 512 });

    await setAvatarFromUri('file:///p.jpg', {
      width: 1200,
      height: 1600,
      rotation: 90,
      rect: { x: 0.5, y: 0.25, width: 0.375, height: 0.5 },
    });

    expect(mockManipulate.mock.calls[0][1]).toEqual([{ rotate: 90 }]);
    // Measured on the turned picture (1600×1200), not the original.
    expect(mockManipulate.mock.calls[1][0]).toBe('file:///turned.jpg');
    expect(mockManipulate.mock.calls[1][1][0]).toEqual({
      crop: { originX: 800, originY: 300, width: 600, height: 600 },
    });
  });

  it('puts the old picture back when the upload fails', async () => {
    mockUpload.mockRejectedValue(new Error('offline'));

    await expect(setAvatarFromUri('file:///p.jpg', { width: 512, height: 512 })).rejects.toThrow('offline');
    expect(useProfileStore.getState().pendingAvatarUri).toBeNull();
  });
});

it('removeAvatar goes back to the initials', async () => {
  useProfileStore.setState({
    profile: { name: 'Maya Rao', email: null, avatarUrl: 'https://cdn.test/a.jpg', avatarId: 'av1' },
  });
  mockAuthenticatedFetch.mockResolvedValue(json(wireProfile));

  await removeAvatar();

  expect(mockAuthenticatedFetch).toHaveBeenCalledWith('/v1/me/avatar', { method: 'DELETE' });
  expect(useProfileStore.getState().profile?.avatarUrl).toBeNull();
});
