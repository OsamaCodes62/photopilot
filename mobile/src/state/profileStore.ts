// mobile/src/state/profileStore.ts
//
// The signed-in account's name, email and photo — what the Profile tab, its
// tab-bar icon, Home's account avatar and the Account screen all draw
// (Design/design_handoff_profile). `null` while anonymous.
//
// Its own store rather than a field on commerce/signIn.ts's `useAccountStore`
// because commerce/profile.ts (which fills it from the network) is called BY
// signIn.ts after every sign-in, and a store living in signIn.ts would make
// that a cycle.
import { create } from 'zustand';

export interface AccountProfile {
  name: string | null;
  email: string | null;
  /** A short-lived signed URL — never a cache key; see `avatarId`. */
  avatarUrl: string | null;
  /** Changes exactly when the photo does, so images cache by it. */
  avatarId: string | null;
}

interface ProfileState {
  profile: AccountProfile | null;
  /** The photo being uploaded, shown in place of the old one until the
   *  server answers, so a pick never looks like it did nothing. */
  pendingAvatarUri: string | null;
  setProfile(profile: AccountProfile | null): void;
  setPendingAvatar(uri: string | null): void;
}

export const useProfileStore = create<ProfileState>((set) => ({
  profile: null,
  pendingAvatarUri: null,
  setProfile(profile) {
    set({ profile });
  },
  setPendingAvatar(pendingAvatarUri) {
    set({ pendingAvatarUri });
  },
}));
