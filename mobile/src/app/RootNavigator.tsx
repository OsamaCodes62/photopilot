// mobile/src/app/RootNavigator.tsx
//
// Step 25. Root native-stack whose first screen is the tab navigator, with
// editor/processing/result/error/paywall pushed above it — that's what
// gets "no tab bar in the editor" structurally, not by conditionally hiding
// it. Ten routes: the eight this navigator opened with (not the design's
// nine — see routes.ts on why the Picker route is dropped rather than left
// dangling), plus StyleDetail and EarnCredits from
// Design/design_handoff_home_rn.
/* eslint-disable @typescript-eslint/no-require-imports -- lazy screens: `getComponent` + `require` is React Navigation's documented way to defer a route's module. */
import React from 'react';
import { Platform, StatusBar, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { TabNavigator } from './TabNavigator';
import type { RootStackParamList } from './routes';

// Every route but Tabs is `getComponent`, not `component`: its module (and
// what it drags in — the editor's Skia pipeline, the processing and
// rendering code, the share and media-library modules) loads the first time
// the route is opened, not before the first frame. Before this, launch ran
// ~860 KB of app code for screens nobody had opened yet. Expo's Metro keeps
// a `require` inside a function lazy, so this needs no bundler setting.

const Stack = createNativeStackNavigator<RootStackParamList>();

/** The card presentation every full-height modal uses (Paywall, EarnCredits,
 *  SignIn, SignInEmail, SetNewPassword).
 *
 *  On iOS `presentation: 'modal'` is UIKit's page sheet: it starts below the
 *  status bar, rounds its top corners and leaves the screen underneath
 *  peeking out above it. On Android the same option is a plain full-screen
 *  card drawn edge-to-edge, so the screens' fixed header offsets
 *  (`inset.paywallTop`, the sign-in grabber band) put the close and back
 *  buttons under the status bar. Android gets the page-sheet look drawn by
 *  hand instead: a transparent modal, so the screen underneath stays drawn,
 *  whose content starts a little below the status bar with the same rounded
 *  top. The screens themselves are unchanged on both platforms. */
const ANDROID_SHEET_TOP = (StatusBar.currentHeight ?? 24) + 10;
const MODAL_CARD_OPTIONS =
  Platform.OS === 'android'
    ? ({
        presentation: 'transparentModal',
        animation: 'slide_from_bottom',
        contentStyle: { marginTop: ANDROID_SHEET_TOP, backgroundColor: 'transparent' },
      } as const)
    : ({ presentation: 'modal', animation: 'slide_from_bottom' } as const);

/** The rounded top, on Android. Not on `contentStyle`: Android does not clip
 *  the native screen container to its own corner radius, so the screen's
 *  background painted straight over them. A plain View does clip. */
const androidSheetStyle = {
  flex: 1,
  borderTopLeftRadius: 24,
  borderTopRightRadius: 24,
  overflow: 'hidden',
} as const;
const MODAL_CARD_LAYOUT =
  Platform.OS === 'android'
    ? ({ children }: { children: React.ReactNode }) => <View style={androidSheetStyle}>{children}</View>
    : undefined;

const SHEET_OPTIONS = {
  presentation: 'transparentModal',
  animation: 'none',
  gestureEnabled: false,
} as const;

export function RootNavigator() {
  return (
    // `freezeOnBlur`: a screen covered by another stops rendering until it is
    // on top again — the upload screen's typewriter placeholder and the
    // editor's rotating prompt hint used to keep ticking under Processing
    // and Result, on the same JS thread as the upload.
    <Stack.Navigator screenOptions={{ headerShown: false, freezeOnBlur: true }}>
      <Stack.Screen name="Tabs" component={TabNavigator} />
      <Stack.Screen name="Editor" getComponent={() => require('../screens/EditorScreen').EditorScreen} />
      <Stack.Screen name="Processing" getComponent={() => require('../screens/ProcessingScreen').ProcessingScreen} options={{ gestureEnabled: false }} />
      <Stack.Screen name="Result" getComponent={() => require('../screens/ResultScreen').ResultScreen} />
      <Stack.Screen name="Error" getComponent={() => require('../screens/ErrorScreen').ErrorScreen} />
      {/* Presented modally from EarnCredits and vice versa (PaywallScreen /
          EarnCreditsScreen "onEarnCredits/onGoPro" defaults push a fresh
          instance of the other) — same presentation as each other so
          pushing one from within the other gets the native modal-stacking
          transition (the presenting card recedes, rounds and dims) for
          free. That can leave the pair several deep after some bouncing;
          both screens' close button uses closeCommercialModal (app/
          closeCommercialModal.ts) to pop the whole chain in one step
          rather than unwinding it one push at a time.
          animationTypeForReplace: 'push' on Paywall is for
          ProcessingScreen's unrelated out-of-credits replace('Paywall'). */}
      <Stack.Screen
        name="Paywall"
        getComponent={() => require('../screens/PaywallScreen').PaywallScreen}
        options={{ ...MODAL_CARD_OPTIONS, animationTypeForReplace: 'push' }}
        layout={MODAL_CARD_LAYOUT}
      />
      {/* Pushed, not modal — Design/design_handoff_home_rn §2. */}
      <Stack.Screen name="StyleDetail" getComponent={() => require('../screens/StyleDetailScreen').StyleDetailScreen} />
      <Stack.Screen name="TemplateUpload" getComponent={() => require('../screens/TemplateUploadScreen').TemplateUploadScreen} />
      <Stack.Screen name="CategoryDetail" getComponent={() => require('../screens/CategoryDetailScreen').CategoryDetailScreen} />
      <Stack.Screen
        name="EarnCredits"
        getComponent={() => require('../screens/EarnCreditsScreen').EarnCreditsScreen}
        options={MODAL_CARD_OPTIONS}
        layout={MODAL_CARD_LAYOUT}
      />
      <Stack.Screen name="Account" getComponent={() => require('../screens/AccountScreen').AccountScreen} />
      {/* Design/design_handoff_profile's sheets. Transparent modals, so the
          screen underneath stays drawn behind the dim, and the sheet — not
          the navigator — plays the slide (design/profile/SheetModal.tsx). */}
      <Stack.Screen name="ProfilePhoto" getComponent={() => require('../screens/ProfilePhotoSheet').ProfilePhotoSheet} options={SHEET_OPTIONS} />
      <Stack.Screen name="SignOutConfirm" getComponent={() => require('../screens/SignOutConfirmSheet').SignOutConfirmSheet} options={SHEET_OPTIONS} />
      <Stack.Screen name="ProjectOptions" getComponent={() => require('../screens/ProjectOptionsSheet').ProjectOptionsSheet} options={SHEET_OPTIONS} />
      <Stack.Screen name="RenameProject" getComponent={() => require('../screens/RenameProjectSheet').RenameProjectSheet} options={SHEET_OPTIONS} />
      <Stack.Screen name="EditName" getComponent={() => require('../screens/EditNameSheet').EditNameSheet} options={SHEET_OPTIONS} />
      <Stack.Screen name="DeleteAccount" getComponent={() => require('../screens/DeleteAccountScreen').DeleteAccountScreen} options={SHEET_OPTIONS} />
      {/* Full screen, and no swipe-to-dismiss: every touch on it is a drag
          or a pinch on the photo. */}
      <Stack.Screen
        name="AvatarCrop"
        getComponent={() => require('../screens/AvatarCropScreen').AvatarCropScreen}
        options={{ presentation: 'fullScreenModal', animation: 'slide_from_bottom', gestureEnabled: false }}
      />
      {/* Two modal cards, same options as the Paywall/EarnCredits pair above
          and for the same reason: pushing SignInEmail above SignIn is what
          produces the native stacked-sheet transition rather than a dismiss
          followed by an unrelated present. */}
      <Stack.Screen name="SignIn" getComponent={() => require('../screens/SignInScreen').SignInScreen} options={MODAL_CARD_OPTIONS} layout={MODAL_CARD_LAYOUT} />
      <Stack.Screen name="SignInEmail" getComponent={() => require('../screens/SignInEmailScreen').SignInEmailScreen} options={MODAL_CARD_OPTIONS} layout={MODAL_CARD_LAYOUT} />
      <Stack.Screen name="SetNewPassword" getComponent={() => require('../screens/SetNewPasswordScreen').SetNewPasswordScreen} options={MODAL_CARD_OPTIONS} layout={MODAL_CARD_LAYOUT} />
    </Stack.Navigator>
  );
}
