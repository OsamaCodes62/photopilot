module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testPathIgnorePatterns: ['/node_modules/', '/mobile-vendor-src/'],
  // jest-expo's own transformIgnorePatterns (jest-preset.js) doesn't cover
  // `uuid` — v14 ships ESM-only, and Jest's CJS runtime can't parse its
  // `export` syntax un-transformed. Extends the preset's own pattern rather
  // than replacing it (setting this key overrides the preset's array, it
  // doesn't merge with it).
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|uuid))',
    '/node_modules/react-native-reanimated/plugin/',
  ],
};
