// mobile/App.tsx
//
// Step 25. There was no navigation architecture to reuse — this used to be
// `const [editing, setEditing] = useState(false)`, and the React
// Navigation packages already in package.json were imported nowhere.
// Treated as greenfield. NOT Expo Router: that's a file-system-routing
// migration of the whole app for a 3-tab product with no deep-linking
// requirement — the largest single change this milestone could make for no
// user-visible gain.
//
// The three original providers stay, in the same order (GestureHandlerRootView
// > SafeAreaProvider > ErrorBoundary); NavigationContainer and KeyboardProvider
// are added inside them. The global <StatusBar style="light"/> is gone —
// Home/Projects/Profile are paper (#F5F2ED) and need dark content; each
// screen sets its own bar style instead of one global override.
//
// ImportSheetHost renders AFTER RootNavigator, as its sibling, so it paints
// on top of the entire navigation tree — tab bar included. See
// state/importSheetStore.ts for why it can't just be a BottomSheet mounted
// inside HomeScreen.
import React, { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { NavigationContainer } from '@react-navigation/native';
import { Dimensions, InteractionManager, Linking, StyleSheet } from 'react-native';
import * as ScreenOrientation from 'expo-screen-orientation';
import { ImportSheetHost } from './src/app/ImportSheetHost';
import { navigate, navigationRef, whenNavigationReady } from './src/app/navigationRef';
import { useToastStore } from './src/state/toastStore';
import { RootNavigator } from './src/app/RootNavigator';
import { ErrorBoundary } from './src/ui/components/ErrorBoundary';
import { Toast } from './src/design/components/Toast';
import { colors } from './src/design';
import { useDecodeBenchTrigger } from './src/imaging/useDecodeBenchTrigger';
import { refreshEntitlement } from './src/commerce/entitlement';
import { prefetchPlans } from './src/commerce/purchases';
import { finishSupabaseCallback } from './src/commerce/signIn';

export default function App() {
  // Development-only, and inert until `photopilot://bench` is opened. See
  // src/imaging/decodeBench.ts for what it measures and why.
  useDecodeBenchTrigger();
  // The manifest no longer pins portrait (Android 16 ignores that on large
  // screens anyway), so phones are held to portrait here; tablets and
  // foldables (>= 600dp shortest side) rotate and resize freely.
  useEffect(() => {
    const { width, height } = Dimensions.get('window');
    if (Math.min(width, height) < 600) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
    }
  }, []);
  // After the first frame and its layout, not during them: the balance
  // refresh is network and JSON work Home does not need to draw, and it
  // shares its `/v1/me` with Home's own account hydration (commerce/me.ts).
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => {
      refreshEntitlement().catch(() => undefined);
      // So the plans screen opens with real prices already in hand.
      prefetchPlans();
    });
    return () => task.cancel();
  }, []);
  useEffect(() => {
    // Email links: a confirmed sign-up signs straight in, a password reset
    // opens the card that sets the new one, and a dead link says so rather
    // than opening the app to nothing.
    const complete = async (url: string) => {
      try {
        const outcome = await finishSupabaseCallback(url);
        if (outcome === 'signedIn') useToastStore.getState().show("Email confirmed. You're signed in.");
        if (outcome === 'passwordReset') await whenNavigationReady(() => navigate('SetNewPassword'));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'That link could not be used.';
        useToastStore.getState().show(message, 'error');
      }
    };
    Linking.getInitialURL().then((url) => { if (url) void complete(url); });
    const subscription = Linking.addEventListener('url', ({ url }) => void complete(url));
    return () => subscription.remove();
  }, []);

  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ErrorBoundary>
          <KeyboardProvider>
            <NavigationContainer ref={navigationRef}>
              <RootNavigator />
              <ImportSheetHost />
              <Toast />
            </NavigationContainer>
          </KeyboardProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.paper,
  },
});
