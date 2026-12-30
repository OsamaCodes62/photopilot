require('@shopify/react-native-skia/jestSetup');
require('react-native-gesture-handler/jestSetup');
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

// react-native-keyboard-controller reaches for its native module at IMPORT
// time (bindings.native.ts builds a NativeEventEmitter in module scope), so
// merely importing anything from it throws under Jest. The library ships a
// mock for exactly this; registering it here rather than in each test keeps
// "a component listens for keyboard events" from being a reason a unit test
// has to know about the keyboard library at all.
jest.mock('react-native-keyboard-controller', () =>
  require('react-native-keyboard-controller/jest'));

// expo-video's player is a native shared object, constructed at import time
// (VideoPlayer extends the native class), so importing it throws under Jest.
// The stand-in records play/pause and renders the view as a plain View, which
// is all a screen test needs from a muted decorative clip.
jest.mock('expo-video', () => {
  const React = require('react');
  const { View } = require('react-native');
  const makePlayer = () => ({ loop: false, muted: false, play: jest.fn(), pause: jest.fn() });
  return {
    useVideoPlayer: (_source, setup) => {
      const ref = React.useRef(null);
      if (ref.current === null) {
        ref.current = makePlayer();
        if (setup) setup(ref.current);
      }
      return ref.current;
    },
    VideoView: (props) => React.createElement(View, { testID: 'video-view', ...props, player: undefined }),
  };
});
