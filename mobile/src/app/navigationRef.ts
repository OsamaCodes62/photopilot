// mobile/src/app/navigationRef.ts
//
// useNavigation() only works from a component rendered INSIDE a screen in
// the navigator tree — it looks for the nearest screen-provided navigation
// context, not just NavigationContainer's own context. ImportSheetHost is
// deliberately a sibling of the whole RootNavigator (see App.tsx), not
// nested inside any screen, so it needs the documented alternative:
// navigate from outside the navigator via a ref, the same pattern normally
// used from outside React entirely (middleware, deep-link handlers).
//
// react-navigation's own docs recommend exactly this `as never` shape for
// this helper: the ref's real `navigate` signature is a conditional type
// keyed on a literal route name, which resolves correctly when called
// directly (`navigationRef.navigate('Editor', {...})`) but not through a
// second layer of generics — hence `name: string`, not `name: RouteName`,
// trading this one call site's route-name type safety for the helper being
// callable at all.
import { createNavigationContainerRef } from '@react-navigation/native';
import type { RootStackParamList } from './routes';

export const navigationRef = createNavigationContainerRef<RootStackParamList>();

type LooseNavigate = (name: string, params?: object) => void;

export function navigate(name: keyof RootStackParamList, params?: object): void {
  if (!navigationRef.isReady()) return;
  (navigationRef.navigate as LooseNavigate)(name, params);
}

/** Runs `action` once the navigator can take it. A link that cold-starts the
 *  app finishes its network exchange whenever it finishes — usually after the
 *  navigator mounts, but nothing guarantees that. Gives up after ~5 s. */
export async function whenNavigationReady(action: () => void): Promise<void> {
  for (let i = 0; i < 50 && !navigationRef.isReady(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (navigationRef.isReady()) action();
}
