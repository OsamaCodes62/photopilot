// mobile/src/imaging/MaskCanvas.tsx
//
// Hard piece 2 (plan/05-milestone-1.md Step 17). What transfers from
// PhotoLab: exactly one idea — src/features/brush-tool/DrawingOverlay.tsx's
// normalised points (nx = x/width). Everything else is rebuilt:
//   - every gesture callback there is wrapped in runOnJS, so every finger
//     sample crosses to JS. Here, only onEnd crosses (one runOnJS call per
//     stroke, to commit it).
//   - it copies the whole point array into React state per sample (a full
//     canvas re-render per touch sample). Here, live points live in a
//     SharedValue and drive a single Skia <Path> via usePathValue — no
//     React render while dragging.
//   - it paints #000000 for "erase", which paints black, not a real erase.
//     Real erase is Porter-Duff destination-out (BlendMode.DstOut = 8,
//     `r = d*(1-sa)` — exactly what CSS globalCompositeOperation
//     'destination-out' compiles to, verified against the extracted
//     @shopify/react-native-skia 2.2.12's BlendMode.d.ts), declaratively
//     `blendMode="dstOut"` (SkEnum<T> = Uncapitalize<keyof T>).
//   - it emits one <Line> per consecutive point pair (300 points = 299
//     nodes, rebuilt every sample, butt-capped so segments look disjointed
//     at direction changes). Here it's one <Path> per stroke, built with
//     quadTo through midpoints for smooth joins, memoised per (id, w, h).
//
// The one thing that will bite: a blend mode composites against whatever is
// in the CURRENT LAYER. If the erase Path were a sibling of the photo,
// dstOut would punch a transparent hole straight through the photo itself.
// The mask group below is isolated with `<Group layer>` specifically so
// dstOut only erases within that isolated layer's own strokes.
//
// Radius normalises to stage WIDTH specifically (BRUSH_RADII, in
// imaging/maskGeometry.ts), not min(width, height) — overlapping strokes
// compounding to a darker orange is correct, not a bug to fix.
import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { Canvas, Group, Path, Rect, Skia, usePathValue } from '@shopify/react-native-skia';
import type { SkPath } from '@shopify/react-native-skia';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { v4 as uuidv4 } from 'uuid';
import { duration } from '../design/motion';
import type { MaskStroke } from '../domain/types';
import { computeSmoothPathCommands } from './maskGeometry';

const MASK_COLOR = 'rgba(194,90,46,0.62)';
const INACTIVE_OPACITY = 0.72;
// design_handoff_brush_mask_edit_flow's full-screen brush mode: the whole
// photo dims under this scrim, and the painted region is punched back to
// full brightness (see this file's header for the `dimBackground` group's
// blendMode="clear" trick — a real hole through the scrim, not a CSS
// backdrop-filter approximation, which RN/Skia has no equivalent for).
const SCRIM_COLOR = 'rgba(6,6,8,0.5)';
// How long the brush cursor lingers after the finger lifts (design's own
// "show the cursor circle for ~400ms after lift") before fading out.
const CURSOR_LINGER_MS = 400;
const CURSOR_BORDER = 'rgba(255,255,255,0.85)';

/** Replays maskGeometry.ts's computeSmoothPathCommands onto a real SkPath —
 *  kept this thin specifically so the actual smoothing math is testable
 *  without a Skia runtime (see that module and its tests). */
function buildSmoothPath(path: SkPath, points: readonly (readonly [number, number])[]): void {
  'worklet';
  path.reset();
  for (const cmd of computeSmoothPathCommands(points)) {
    if (cmd.type === 'moveTo') path.moveTo(cmd.x, cmd.y);
    else if (cmd.type === 'quadTo') path.quadTo(cmd.x1, cmd.y1, cmd.x2, cmd.y2);
    else path.lineTo(cmd.x, cmd.y);
  }
}

function buildCommittedPath(stroke: MaskStroke, width: number, height: number): SkPath {
  const path = Skia.Path.Make();
  const displayPoints = stroke.pts.map(([nx, ny]) => [nx * width, ny * height] as [number, number]);
  buildSmoothPath(path, displayPoints);
  return path;
}

interface MaskCanvasProps {
  width: number;
  height: number;
  masking: boolean; // mask mode active: full opacity, touchable
  brushRadius: number; // fraction of stage width — see BRUSH_RADII
  erase: boolean;
  strokes: MaskStroke[]; // committed strokes, owned by the caller (undo/clear live there)
  onStrokeComplete: (stroke: MaskStroke) => void;
  /** BrushMaskScreen.tsx's full-screen mode only — false (the default) for
   *  every other mount, which keeps PhotoStage.tsx's persisted-mask view
   *  pixel-identical to before this prop existed. Dims the whole canvas with
   *  a scrim and punches the painted region back to full brightness. */
  dimBackground?: boolean;
  /** BrushMaskScreen.tsx's full-screen mode only. Draws the 56pt cursor
   *  circle that follows the finger while painting and lingers ~400ms after
   *  it lifts (see CURSOR_LINGER_MS). */
  showCursor?: boolean;
  /** Pins a cursor circle at the centre of the canvas, at the size the brush
   *  currently paints, while BrushMaskScreen's size slider is being dragged.
   *  Deliberately the SAME circle the finger cursor uses, off the same
   *  `liveStrokeWidth` — a preview drawn from its own copy of the geometry
   *  could disagree with what the brush actually paints, which would make it
   *  worse than no preview. Non-interactive and hidden from accessibility;
   *  the slider itself is the control. */
  previewCursor?: boolean;
}

export function MaskCanvas({
  width,
  height,
  masking,
  brushRadius,
  erase,
  strokes,
  onStrokeComplete,
  dimBackground = false,
  showCursor = false,
  previewCursor = false,
}: MaskCanvasProps) {
  const livePts = useSharedValue<[number, number][]>([]);
  const liveRadius = useSharedValue(brushRadius);
  const liveErase = useSharedValue(erase);
  const cursorX = useSharedValue(0);
  const cursorY = useSharedValue(0);
  const cursorOpacity = useSharedValue(0);
  // Refs, not shared values: read once inside the worklet's onEnd via a
  // plain JS closure captured at gesture-creation time would go stale, but
  // these two are only ever read from the JS-thread runOnJS callback below,
  // so a ref (kept current every render) is simpler than a shared value.
  const radiusRef = useRef(brushRadius);
  radiusRef.current = brushRadius;
  const eraseRef = useRef(erase);
  eraseRef.current = erase;

  // usePathValue is a Skia hook, not one of Reanimated's own — it isn't in
  // the babel plugin's fixed auto-worklet-ize list, so this callback needs
  // the explicit 'worklet' pragma. Without it, Skia's own useDerivedValue
  // (inside usePathValue) tries to call this on the UI thread, where it
  // arrives as inert serialized data, not a function: "cb is not a function
  // (it is Object)" on first stroke.
  //
  // `livePts.value` holds NORMALISED points (nx = e.x / width, same as every
  // committed stroke's own `pts` — see MaskStroke's own doc comment), so it
  // needs the exact same nx*width/ny*height denormalisation buildCommittedPath
  // does below before it's a real path in canvas pixels. Skipping that step
  // built the path directly out of ~0..1-sized coordinates — visually a
  // single stuck-together dot up near the canvas's own (0,0) corner, with
  // the brush's real (and large) strokeWidth the only reason it was visible
  // at all: the live stroke while dragging landed nowhere near the actual
  // finger/cursor position, only snapping to the right place once `onEnd`
  // committed it through buildCommittedPath's own correct math.
  const livePath = usePathValue((path) => {
    'worklet';
    const displayPoints = livePts.value.map(([nx, ny]) => [nx * width, ny * height] as [number, number]);
    buildSmoothPath(path, displayPoints);
  });

  const commitStroke = useCallback(
    (pts: [number, number][]) => {
      if (pts.length === 0) return;
      onStrokeComplete({ pts, r: radiusRef.current, erase: eraseRef.current });
    },
    [onStrokeComplete]
  );

  const pan = Gesture.Pan()
    .minDistance(0)
    .enabled(masking)
    .onBegin((e) => {
      liveRadius.value = brushRadius;
      liveErase.value = erase;
      livePts.value = [[e.x / width, e.y / height]];
      cursorX.value = e.x;
      cursorY.value = e.y;
      cursorOpacity.value = 1;
    })
    .onUpdate((e) => {
      livePts.value = [...livePts.value, [e.x / width, e.y / height]];
      cursorX.value = e.x;
      cursorY.value = e.y;
    })
    .onEnd(() => {
      const finished = livePts.value;
      livePts.value = [];
      cursorOpacity.value = withDelay(CURSOR_LINGER_MS, withTiming(0, { duration: duration.fade }));
      runOnJS(commitStroke)(finished);
    });

  const committedPaths = useMemo(
    () => strokes.map((s) => ({ id: uuidv4(), stroke: s, path: buildCommittedPath(s, width, height) })),
    [strokes, width, height]
  );

  const liveStrokeWidth = brushRadius * width;

  // Faded rather than mounted/unmounted: the preview appears and disappears
  // on every touch of the size slider, and a hard pop each time reads as a
  // glitch on a surface whose whole job is to look considered.
  const previewOpacity = useSharedValue(0);
  useEffect(() => {
    previewOpacity.value = withTiming(previewCursor ? 1 : 0, { duration: duration.fade });
  }, [previewCursor, previewOpacity]);

  const previewStyle = useAnimatedStyle(() => ({ opacity: previewOpacity.value }));

  const cursorStyle = useAnimatedStyle(() => ({
    opacity: cursorOpacity.value,
    transform: [
      { translateX: cursorX.value - liveStrokeWidth / 2 },
      { translateY: cursorY.value - liveStrokeWidth / 2 },
    ],
  }));

  // Accessibility, stated plainly because it is a real limit: this surface
  // is a freehand paint gesture, and there is no non-gesture equivalent of
  // "paint over the woman's jacket" to expose — no accessibilityAction can
  // stand in for it, and inventing a shape picker is not this change's job.
  // What IS exposed is the state a sighted user reads off the canvas (mask
  // mode, whether anything is selected, paint vs erase) plus where the
  // controls that ARE operable live (BrushRow, in the tray below). While
  // mask mode is off, this overlay is `pointerEvents: none` and PhotoStage's
  // own AREA SELECTED chip already reports the selection, so it drops out of
  // the reading order entirely rather than duplicating it.
  const hasSelection = strokes.length > 0;
  const maskLabel = hasSelection
    ? `Brush selection canvas, area selected. ${erase ? 'Erasing' : 'Painting'}.`
    : `Brush selection canvas, nothing selected yet. ${erase ? 'Erasing' : 'Painting'}.`;

  return (
    <GestureDetector gesture={pan}>
      <View
        accessible={masking}
        accessibilityRole="image"
        accessibilityLabel={masking ? maskLabel : undefined}
        accessibilityHint={
          masking
            ? 'Drag a finger across the photo to paint the area to change. Brush size, Erase and Done are in the toolbar below the photo.'
            : undefined
        }
        accessibilityElementsHidden={!masking}
        importantForAccessibility={masking ? 'yes' : 'no-hide-descendants'}
        style={[StyleSheet.absoluteFill, { width, height }]}
        pointerEvents={masking ? 'auto' : 'none'}
      >
        <Canvas style={{ width, height }}>
          {/* BrushMaskScreen.tsx's full-screen mode only (dimBackground).
              Isolated in its own `layer` — same reason MASK_COLOR's group
              below needs one (this file's header): blendMode="clear" erases
              whatever is in the CURRENT layer, and if this scrim were a
              sibling of the photo one level up, clearing would punch a
              transparent hole through the photo itself instead of just this
              scrim. Strokes replay in commit order exactly like the tinted
              group below: a paint stroke clears the scrim (punches through
              to the plain photo), an erase stroke re-covers that spot with
              the SAME scrim color — undoing a punch is "paint the dimming
              back", not a second clear. */}
          {dimBackground && (
            <Group layer>
              <Rect x={0} y={0} width={width} height={height} color={SCRIM_COLOR} />
              {committedPaths.map(({ id, stroke, path }) => (
                <Path
                  key={`scrim-${id}`}
                  path={path}
                  style="stroke"
                  strokeWidth={stroke.r * width}
                  strokeCap="round"
                  strokeJoin="round"
                  color={stroke.erase ? SCRIM_COLOR : '#000000'}
                  blendMode={stroke.erase ? 'srcOver' : 'clear'}
                />
              ))}
              <Path
                path={livePath}
                style="stroke"
                strokeWidth={liveStrokeWidth}
                strokeCap="round"
                strokeJoin="round"
                color={erase ? SCRIM_COLOR : '#000000'}
                blendMode={erase ? 'srcOver' : 'clear'}
              />
            </Group>
          )}

          <Group layer opacity={masking ? 1 : INACTIVE_OPACITY}>
            {committedPaths.map(({ id, stroke, path }) => (
              <Path
                key={id}
                path={path}
                style="stroke"
                strokeWidth={stroke.r * width}
                strokeCap="round"
                strokeJoin="round"
                color={MASK_COLOR}
                blendMode={stroke.erase ? 'dstOut' : 'srcOver'}
              />
            ))}
            <Path
              path={livePath}
              style="stroke"
              strokeWidth={liveStrokeWidth}
              strokeCap="round"
              strokeJoin="round"
              color={MASK_COLOR}
              blendMode={erase ? 'dstOut' : 'srcOver'}
            />
          </Group>
        </Canvas>

        {showCursor && (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.cursor,
              { width: liveStrokeWidth, height: liveStrokeWidth, borderRadius: liveStrokeWidth / 2 },
              cursorStyle,
            ]}
          />
        )}

        {showCursor && (
          <Animated.View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.cursor,
              {
                width: liveStrokeWidth,
                height: liveStrokeWidth,
                borderRadius: liveStrokeWidth / 2,
                // Centred in the canvas rather than at the last touch point:
                // the brush size is being chosen before there is a touch to
                // anchor to, and the centre is the one spot guaranteed to be
                // on-photo at every size.
                left: (width - liveStrokeWidth) / 2,
                top: (height - liveStrokeWidth) / 2,
              },
              previewStyle,
            ]}
          />
        )}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  cursor: {
    position: 'absolute',
    left: 0,
    top: 0,
    borderWidth: 2,
    borderColor: CURSOR_BORDER,
  },
});
