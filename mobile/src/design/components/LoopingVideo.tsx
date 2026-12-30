// mobile/src/design/components/LoopingVideo.tsx
//
// A bundled, muted, looping clip: the paywall's promo and the editor tour's
// demos. One component so every clip behaves the same way:
//
//  * Muted and without controls — these are illustrations, not media.
//  * Plays only while `active` (its screen is in front, its tooltip is the
//    one showing). A clip behind another screen keeps decoding otherwise.
//  * Reduce Motion shows the first frame and never starts, per the paywall
//    handoff's "pause-on-blur / Reduce Motion" note (PaywallPromoClip).
//
// MP4 (H.264) on purpose: it is the one format both Android and iOS decode
// natively, so each clip ships once. Encoded muted at the size it is shown
// (assets/video/, see docs/ASSET-SPECS.md).
import React, { useEffect } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import type { VideoContentFit } from 'expo-video';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';

interface LoopingVideoProps {
  /** A `require('…/assets/video/x.mp4')`. */
  source: number;
  style?: StyleProp<ViewStyle>;
  contentFit?: VideoContentFit;
  /** Plays while true; paused (and held on its frame) while false. */
  active?: boolean;
}

export function LoopingVideo({ source, style, contentFit = 'cover', active = true }: LoopingVideoProps) {
  const reduceMotion = useReduceMotionEnabled();
  const player = useVideoPlayer(source, (p) => {
    p.loop = true;
    p.muted = true;
  });

  useEffect(() => {
    if (active && !reduceMotion) player.play();
    else player.pause();
  }, [player, active, reduceMotion]);

  return (
    <VideoView
      player={player}
      style={style}
      contentFit={contentFit}
      nativeControls={false}
      fullscreenOptions={{ enable: false }}
      allowsPictureInPicture={false}
      // Android: a TextureView, not the default SurfaceView. A SurfaceView
      // ignores the parent's rounded corners and clipping, and these clips
      // sit inside a rounded tooltip card and under the paywall's fade.
      surfaceType="textureView"
      // Decorative: the copy beside it says what it shows.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
