module.exports = ({ config }) => {
const { withAndroidManifest } = require('@expo/config-plugins');

// The native Mobile Ads SDK installs a startup provider whenever the package is
// linked. Omitting its config plugin therefore does not disable the SDK: it
// leaves Android with an invalid manifest placeholder and the app crashes
// before React Native starts. Google's sample app IDs are safe for internal
// builds and ensure every linked native build has valid startup metadata.
const TEST_ADMOB_APP_IDS = {
  android: 'ca-app-pub-3940256099942544~3347511713',
  ios: 'ca-app-pub-3940256099942544~1458002511',
};

// Google Play purchase dialogs can leave the app briefly. Keep MainActivity
// alive through that handoff so the Billing flow can finish.
const withPurchaseLaunchMode = (expoConfig) => withAndroidManifest(expoConfig, (modified) => {
  const activities = modified.modResults.manifest.application?.[0]?.activity ?? [];
  const main = activities.find((activity) => activity.$?.['android:name']?.endsWith('MainActivity'));
  if (main) main.$['android:launchMode'] = 'singleTop';
  // expo-dev-client's `exp+<slug>` scheme, which `expo start` uses to open
  // this app instead of Expo Go. Expo's own scheme mod skips any activity
  // that is not singleTask, so add it to the app-scheme filter here.
  const devClientScheme = `exp+${expoConfig.slug}`;
  const filter = main?.['intent-filter']?.find((f) =>
    f.data?.some((d) => d.$?.['android:scheme'] === expoConfig.scheme));
  if (filter && !filter.data.some((d) => d.$?.['android:scheme'] === devClientScheme)) {
    filter.data.push({ $: { 'android:scheme': devClientScheme } });
  }
  return modified;
});
config.plugins.push(withPurchaseLaunchMode);

const isProduction =
  process.env.EXPO_PUBLIC_APP_ENV === 'production' ||
  process.env.EAS_BUILD_PROFILE === 'production';
const buildPlatform = process.env.EAS_BUILD_PLATFORM;
const configuredAndroidAppId = process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID;
const configuredIosAppId = process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID;

if (
  isProduction &&
  process.env.EAS_BUILD &&
  ((buildPlatform !== 'ios' && !configuredAndroidAppId) ||
    (buildPlatform !== 'android' && !configuredIosAppId))
) {
  throw new Error('Production builds require the AdMob app ID for their target platform.');
}

config.plugins.push([
  'react-native-google-mobile-ads',
  {
    androidAppId: configuredAndroidAppId || TEST_ADMOB_APP_IDS.android,
    iosAppId: configuredIosAppId || TEST_ADMOB_APP_IDS.ios,
  },
]);

// Accounts spec: real device-bound session storage (fixes the previously
// silent AsyncStorage fallback — expo-secure-store was never actually
// installed) and the two federated sign-in SDKs.
config.plugins.push('expo-secure-store');
config.plugins.push('expo-apple-authentication');
// `iosUrlScheme` is the REVERSED_CLIENT_ID from the iOS OAuth client's
// GoogleService-Info.plist (Google Cloud Console -> Credentials). It is
// public (not a secret) but is per-project, so it is read from the
// environment rather than hardcoded — see mobile's README / EAS secrets for
// where EXPO_PUBLIC_GOOGLE_*_IOS_URL_SCHEME is set. commerce/supabase.ts
// derives the iOS client id from this same value. Google Sign-In on Android
// needs no plugin config and no google-services.json: the Android OAuth
// clients are matched by package name and signing SHA-1 in Google Cloud.
const googleIosUrlScheme =
  isProduction
    ? process.env.EXPO_PUBLIC_GOOGLE_PRODUCTION_IOS_URL_SCHEME ||
      process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME
    : process.env.EXPO_PUBLIC_GOOGLE_TESTING_IOS_URL_SCHEME ||
      process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;
// The plugin REJECTS an empty options object — passing `{}` when the scheme is
// unset does not "skip" it, it throws and takes the whole dev server down with
// it. So omit the plugin entirely instead, which is the honest local-dev
// state: no iOS URL scheme means no iOS Google Sign-In to configure. Android
// is unaffected either way.
if (googleIosUrlScheme) {
  config.plugins.push([
    '@react-native-google-signin/google-signin',
    { iosUrlScheme: googleIosUrlScheme },
  ]);
} else if (isProduction && process.env.EAS_BUILD && buildPlatform !== 'android') {
  // Same guard shape as the AdMob one above: silently shipping a production
  // iOS build with Sign in with Google quietly non-functional is worse than
  // failing the build.
  throw new Error(
    'Production iOS builds require EXPO_PUBLIC_GOOGLE_PRODUCTION_IOS_URL_SCHEME ' +
      "(the REVERSED_CLIENT_ID from the iOS OAuth client's GoogleService-Info.plist).",
  );
}

config.extra = {
  ...(config.extra ?? {}),
  eas: {
    ...(config.extra?.eas ?? {}),
    projectId: '00000000-0000-0000-0000-000000000000',
  },
};

return config;
};
