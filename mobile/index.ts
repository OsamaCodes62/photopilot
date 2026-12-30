// react-native-get-random-values MUST be the very first import in the
// entry file. uuid v14's rng.js calls the global crypto.getRandomValues
// directly with no fallback ("ReferenceError: Property 'crypto' doesn't
// exist" on-device — Hermes has no global crypto, unlike Node/Jest, which
// is why this was invisible in every test run this session and only
// surfaced on a real import). This polyfills it, and has to run before
// anything else gets a chance to import uuid transitively (App -> ... ->
// domain/createProject.ts, imaging/MaskCanvas.tsx, ai/mockService.ts all do).
import 'react-native-get-random-values';

import { registerRootComponent } from 'expo';

import App from './App';

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
