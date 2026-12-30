// mobile/src/commerce/profile.ts
//
// The signed-in account's name and photo, against the backend's
// `GET /v1/me` (its `profile`), `PATCH /v1/me/profile` and
// `PUT|DELETE /v1/me/avatar` (backend app/routers/me.py). Design:
// Design/design_handoff_profile.
//
// A photo is uploaded the same way every other picture is — `POST
// /v1/assets`, a direct PUT, commit (ai/upload.ts) — and then named as the
// avatar. It is cropped HERE, before it leaves the phone: the server keeps a
// 512px square and nothing more, so the full-resolution selfie never needs
// to be stored anywhere it was not already.
//
// The last profile seen is kept in AsyncStorage under an `@photopilot/` key,
// so the Profile tab opens on the person's name and initials rather than a
// blank that fills in a moment later — and so the account wipe
// (persistence/accountWipe.ts) removes it with everything else.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image as RNImage } from 'react-native';
import { sharedSession, sharedSessionApiUrl } from '../ai/sessionInstance';
import { avatarCrop, pixelCropFromRect } from '../domain/avatarCrop';
import type { CropBias } from '../domain/avatarCrop';
import type { NormalisedRect } from '../domain/types';
import { fetchMe } from './me';
import { supabase } from './supabase';
import { useEntitlementStore } from '../state/entitlementStore';
import { useProfileStore } from '../state/profileStore';
import type { AccountProfile } from '../state/profileStore';

const PROFILE_CACHE_KEY = '@photopilot/profile';
/** The stored photo's edge on the server; uploading more is wasted bytes. */
const AVATAR_EDGE = 512;

const session = sharedSession;

interface ProfileWire {
  name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
  avatar_id?: string | null;
}

function fromWire(wire: ProfileWire): AccountProfile {
  return {
    name: wire.name ?? null,
    email: wire.email ?? null,
    avatarUrl: wire.avatar_url ?? null,
    avatarId: wire.avatar_id ?? null,
  };
}

function sameProfile(a: AccountProfile | null, b: AccountProfile | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.name === b.name && a.email === b.email && a.avatarId === b.avatarId && a.avatarUrl === b.avatarUrl;
}

async function apply(profile: AccountProfile | null): Promise<void> {
  // Nothing changed — the common case for a refresh — is no render and no
  // write: every avatar on screen (tab bar, Home, Profile) subscribes to this.
  // The signed URL is re-minted per read, so a refresh that only changed
  // THAT keeps the old one: the image is cached by `avatarId` anyway.
  const current = useProfileStore.getState().profile;
  if (profile && current && profile.avatarId && profile.avatarId === current.avatarId) {
    profile = { ...profile, avatarUrl: current.avatarUrl ?? profile.avatarUrl };
  }
  if (sameProfile(current, profile)) return;
  useProfileStore.getState().setProfile(profile);
  try {
    if (profile) await AsyncStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    else await AsyncStorage.removeItem(PROFILE_CACHE_KEY);
  } catch {
    // Only the next cold start's first frame depends on it.
  }
}

async function failure(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  return new Error(body?.error?.message ?? fallback);
}

/** The cached profile, straight away — call when a signed-in session is
 *  found at startup, before `refreshProfile` has had a chance to answer. */
export async function restoreCachedProfile(): Promise<void> {
  if (useProfileStore.getState().profile) return;
  try {
    const raw = await AsyncStorage.getItem(PROFILE_CACHE_KEY);
    if (raw) useProfileStore.getState().setProfile(JSON.parse(raw) as AccountProfile);
  } catch {
    // A corrupt cache is the same as none.
  }
}

/** The name and email this phone's own Supabase session carries — for a
 *  signed-in caller whose backend predates `MeView.profile`, so the Profile
 *  and Account screens still show who is signed in. No photo: that only
 *  ever lives on the backend. */
async function sessionProfile(): Promise<AccountProfile | null> {
  try {
    const { data } = await supabase().auth.getSession();
    const user = data.session?.user;
    if (!user) return null;
    const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
    const name = [meta.full_name, meta.name].find((v): v is string => typeof v === 'string' && v.trim() !== '');
    return { name: name?.trim() ?? null, email: user.email ?? null, avatarUrl: null, avatarId: null };
  } catch {
    return null;
  }
}

/** Re-reads the profile (and, since it is the same response, the balance).
 *  Anonymous callers get `null`, which clears a stale profile. */
export async function refreshProfile({ maxAgeMs = 0 }: { maxAgeMs?: number } = {}): Promise<void> {
  const data = await fetchMe({ maxAgeMs });
  if (!data) return;
  useEntitlementStore.getState().applyServerEntitlement(data.credits, data.subscribed);
  if (!data.user_id) {
    await apply(null);
    return;
  }
  await apply(data.profile ? fromWire(data.profile) : await sessionProfile());
}

/** Signing out and account deletion: nothing about the account stays on
 *  screen. */
export async function forgetProfile(): Promise<void> {
  useProfileStore.getState().setPendingAvatar(null);
  await apply(null);
}

export async function updateName(name: string): Promise<void> {
  if (!session) throw new Error('PhotoPilot API is not configured.');
  const response = await session.authenticatedFetch('/v1/me/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: name.trim() }),
  });
  if (!response.ok) throw await failure(response, 'Your name could not be saved. Try again.');
  await apply(fromWire(await response.json()));
}

function sizeOf(uri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) =>
    RNImage.getSize(uri, (width, height) => resolve({ width, height }), reject)
  );
}

export interface AvatarFraming {
  /** The window the person framed in the avatar cropper
   *  (screens/AvatarCropScreen.tsx), as fractions of the picture AFTER
   *  `rotation`. Absent: the centred square (or `bias`'s). */
  rect?: NormalisedRect;
  /** Clockwise quarter turns applied in the cropper, in degrees. */
  rotation?: 0 | 90 | 180 | 270;
  bias?: CropBias;
  /** The picture's size, when the caller already knows it. */
  width?: number;
  height?: number;
}

/** Cuts the avatar square out of `uri` as the person framed it, and uploads
 *  it as the profile photo. The new photo shows at once, from the local
 *  file, while the upload runs; on failure the old one comes back. */
export async function setAvatarFromUri(uri: string, framing: AvatarFraming = {}): Promise<void> {
  if (!session || !sharedSessionApiUrl) throw new Error('PhotoPilot API is not configured.');
  // Loaded on the first photo, not at launch: this module is on the startup
  // path (commerce/signIn.ts imports it), and these two are only for this.
  /* eslint-disable @typescript-eslint/no-require-imports -- deliberately lazy; see above */
  const { manipulateAsync, SaveFormat } = require('expo-image-manipulator') as typeof import('expo-image-manipulator');
  const { AssetUploader } = require('../ai/upload') as typeof import('../ai/upload');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const store = useProfileStore.getState();
  try {
    let source = uri;
    let size =
      framing.width && framing.height ? { width: framing.width, height: framing.height } : null;
    if (framing.rotation) {
      // Turned first, as a pass of its own, so the crop is measured on the
      // picture exactly as the person saw it — and on its real pixel size,
      // which is the manipulator's answer rather than an assumption.
      const turned = await manipulateAsync(uri, [{ rotate: framing.rotation }], {
        compress: 1,
        format: SaveFormat.JPEG,
      });
      source = turned.uri;
      size = { width: turned.width, height: turned.height };
    }
    size ??= await sizeOf(source);

    const crop = framing.rect
      ? pixelCropFromRect(framing.rect, size.width, size.height)
      : avatarCrop(size.width, size.height, framing.bias);
    const square = await manipulateAsync(
      source,
      [{ crop }, ...(crop.width > AVATAR_EDGE ? [{ resize: { width: AVATAR_EDGE, height: AVATAR_EDGE } }] : [])],
      { compress: 0.88, format: SaveFormat.JPEG }
    );
    store.setPendingAvatar(square.uri);

    const asset = await new AssetUploader(session, sharedSessionApiUrl).upload({
      uri: square.uri,
      mimeType: 'image/jpeg',
      width: square.width,
      height: square.height,
    });
    const response = await session.authenticatedFetch('/v1/me/avatar', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ asset_id: asset.assetId }),
    });
    if (!response.ok) throw await failure(response, 'Your photo could not be saved. Try again.');
    await apply(fromWire(await response.json()));
  } catch (e) {
    throw e instanceof Error && e.message ? e : new Error('Your photo could not be saved. Try again.');
  } finally {
    useProfileStore.getState().setPendingAvatar(null);
  }
}

export async function removeAvatar(): Promise<void> {
  if (!session) throw new Error('PhotoPilot API is not configured.');
  const response = await session.authenticatedFetch('/v1/me/avatar', { method: 'DELETE' });
  if (!response.ok) throw await failure(response, 'Your photo could not be removed. Try again.');
  await apply(fromWire(await response.json()));
}
