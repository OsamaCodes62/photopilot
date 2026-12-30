// mobile/src/state/signInPitchStore.ts
//
// Session-scoped (NOT persisted to disk) latch for the startup sign-in
// bonus pitch (design/components/SignInBonusModal.tsx, mounted from
// screens/HomeScreen.tsx). Zustand module state already IS "per app
// session" — it lives only as long as this JS process does and resets to
// its initial value on the next cold start — so a plain in-memory boolean
// here, with no AsyncStorage/SecureStore backing, is deliberately what
// gives "show at most once per session, but ask again next launch": a user
// who dismisses the pitch (or signs in) will not see it again until they
// reopen the app. That is a product choice, not an oversight — the
// alternative (persisting the dismissal) would silently retire a one-time
// growth nudge forever after a single accidental tap of the close button,
// which costs more than asking once more on the next launch.
//
// Whether the BONUS ITSELF has already been spent is a separate, durable
// question that this store does NOT answer — that lives in
// commerce/signIn.ts's `hasClaimedSignInBonus`, backed by AsyncStorage,
// because re-pitching a bonus that is gone for good would be dishonest even
// on a brand new session.
import { create } from 'zustand';

interface SignInPitchState {
  /** Set the instant HomeScreen's mount effect decides to show (or not
   *  re-show) the pitch, so even a HomeScreen remount within the same
   *  process can't re-arm it. */
  shownThisSession: boolean;
  markShown(): void;
}

export const useSignInPitchStore = create<SignInPitchState>((set) => ({
  shownThisSession: false,
  markShown() {
    set({ shownThisSession: true });
  },
}));
