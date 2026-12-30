// mobile/src/app/closeCommercialModal.ts
//
// Paywall and EarnCredits push a fresh instance of each other on every
// switch (a real push, not a replace — that's what gives the native
// modal-stacking transition: the presenting card recedes, rounds and dims,
// rather than the outgoing one dismissing and the incoming one presenting
// as two separate motions). Bouncing between them a few times leaves
// several deep on the stack. X should close the whole thing in one step,
// not unwind it one push at a time.
//
// SignIn/SignInEmail stack the same way and want the same X, so the walk is
// parameterised by route name rather than duplicated.
import { StackActions } from '@react-navigation/native';

/** Just enough of the navigation prop's shape to do this — the concrete
 *  types React Navigation hands out for a screen prop vs. useNavigation()
 *  aren't mutually assignable, and neither call site needs anything else
 *  from `navigation` here. */
interface NavigationLike {
  getState(): { routes: { name: string }[] };
  dispatch(action: unknown): void;
}

/** Pops the unbroken run of `names` routes sitting on top of the stack, so
 *  one X leaves the whole chain rather than one card of it. */
export function closeModalChain(navigation: NavigationLike, names: readonly string[]) {
  const { routes } = navigation.getState();
  let count = 0;
  for (let i = routes.length - 1; i >= 0; i--) {
    if (!names.includes(routes[i].name)) break;
    count++;
  }
  // `pop(0)` is not a no-op in React Navigation — guard rather than dispatch
  // it, for the case where the chain is somehow not on top.
  if (count > 0) navigation.dispatch(StackActions.pop(count));
}

const COMMERCIAL_ROUTES = ['Paywall', 'EarnCredits'] as const;
const SIGN_IN_ROUTES = ['SignIn', 'SignInEmail'] as const;

export function closeCommercialModal(navigation: NavigationLike) {
  closeModalChain(navigation, COMMERCIAL_ROUTES);
}

/** X on either sign-in card: the chooser and the email form are two stacked
 *  modals, and closing is closing — it never drops the user back onto the
 *  card underneath. */
export function closeSignInModal(navigation: NavigationLike) {
  closeModalChain(navigation, SIGN_IN_ROUTES);
}
