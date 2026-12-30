import React from 'react';
import { act, render } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { LoopingVideo } from '../LoopingVideo';

const mockPlayer = { loop: false, muted: false, play: jest.fn(), pause: jest.fn() };
jest.mock('expo-video', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    useVideoPlayer: (_source: number, setup: (p: typeof mockPlayer) => void) => {
      React.useState(() => setup(mockPlayer));
      return mockPlayer;
    },
    VideoView: () => React.createElement(View),
  };
});

describe('LoopingVideo', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  });

  it('loops muted, plays while active and pauses when not', async () => {
    const { rerender } = render(<LoopingVideo source={1} active />);
    await act(async () => undefined);
    expect(mockPlayer.loop).toBe(true);
    expect(mockPlayer.muted).toBe(true);
    expect(mockPlayer.play).toHaveBeenCalled();

    rerender(<LoopingVideo source={1} active={false} />);
    expect(mockPlayer.pause).toHaveBeenCalled();
  });

  it('never plays under Reduce Motion', async () => {
    jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
    render(<LoopingVideo source={1} active />);
    await act(async () => undefined);
    mockPlayer.play.mockClear();
    await act(async () => undefined);
    expect(mockPlayer.play).not.toHaveBeenCalled();
    expect(mockPlayer.pause).toHaveBeenCalled();
  });
});
