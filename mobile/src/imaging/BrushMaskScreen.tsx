// mobile/src/imaging/BrushMaskScreen.tsx
//
// design_handoff_brush_mask_edit_flow's screen 3, "Brush the area" — entered
// by tapping "Select area" in the prompt tray (features/editor-tools/
// EditTools.tsx), and per that design's
// own README, presented as "a full-screen mode, not a sheet," with its own
// entrance/exit motion ("push mask mode: cross-fade + 150ms scrim fade in").
// EditorScreen.tsx renders this component itself as a cross-fading overlay —
// mounted on TOP of the ordinary header/PhotoStage/tray, which stay mounted
// underneath UNCHANGED for the whole time this is open, rather than being
// replaced by it — specifically so the transition is a real cross-fade onto
// the same visible photo instead of a hard, unanimated cut to a freshly
// mounting screen (an earlier version of this did exactly that: a plain
// `if (masking) return <BrushMaskScreen/>` early return with no transition
// at all, which is not what the design specifies and reads as broken,
// especially with iOS Simulator's Slow Animations on). See EditorScreen.tsx's
// own `masking`/`openMask`/`closeMask` for the animation and state half of
// this. One consequence: this mounts its OWN separate `useImage(imageUri)`
// of the same file PhotoStage already decoded, so there are briefly two
// decodes of the master image rather than one — a deliberate, bounded
// exception to ADR-003 row 19's "at most two decoded SkImages alive" (that
// rule is about the master vs. the comparison original, not this case), and
// one Skia/the OS's own image cache should make cheap in practice since it's
// the identical local file.
//
// State ownership is a plain draft/commit split, not a live-sync-then-revert
// one: `initialStrokes`/`initialRedoStack` seed a LOCAL copy (maskHistory.ts)
// that this screen mutates freely while open; EditorScreen's own
// `maskStrokes`/`maskRedoStack` are untouched until `onDone` hands the final
// copy back. Cancel simply never calls that — EditorScreen's state was never
// touched, so there's nothing to revert. This is what the design's own
// "Cancel discards strokes" means in practice, and it's simpler than
// snapshotting and restoring the same two arrays would have been.
//
// Not implemented: the design's own "two-finger pan/pinch should pan/zoom
// the photo, not paint" — PhotoStage.tsx's own pinch/pan (composedGesture)
// only exists there, disambiguated from its OWN single-finger paint gesture
// by pointer-count constraints on both. Wiring the same disambiguation here,
// PLUS correcting painted-stroke coordinates for whatever zoom/pan is live at
// the moment of the stroke, is a real feature, not a one-line addition, and
// isn't covered by this pass — worth a follow-up, flagged rather than
// half-built. The photo here is fixed at its fitted size.
//
// Like MaskCanvas.tsx and PhotoStage.tsx, this can't be mounted in Jest
// (usePathValue/useImage have no jest-expo Skia mock) — manual on-device
// acceptance only, same as those two.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutChangeEvent, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Canvas, ColorMatrix, Group, Image as SkiaImage, Skia, useImage } from '@shopify/react-native-skia';
import type { SharedValue } from 'react-native-reanimated';
import { colors, radii } from '../design';
import { AppText } from '../design/components/AppText';
import { TextButton } from '../design/components/TextButton';
import { ValueSlider } from '../design/components/ValueSlider';
import { GlassButton } from '../design/components/GlassButton';
import { RedoIcon } from '../design/icons/redo';
import { UndoIcon } from '../design/icons/undo';
import type { MaskStroke, NormalisedRect } from '../domain/types';
import { clearMaskHistory, commitStroke, redoStroke, undoStroke } from './maskHistory';
import type { MaskHistoryState } from './maskHistory';
import { MaskCanvas } from './MaskCanvas';
import { computeStageBox } from './stageGeometry';

const HEADER_HEIGHT = 48;
const MIN_BRUSH_DIAMETER = 8;
const MAX_BRUSH_DIAMETER = 120;
const DEFAULT_BRUSH_DIAMETER = 60;

/** The trailing dashed circle's range. The slot is fixed at the maximum so
 *  the slider beside it keeps a constant width as the dot grows. */
const PREVIEW_DOT_MIN = 10;
const PREVIEW_DOT_MAX = 40;

/** How long the on-photo size preview lingers after the slider is released —
 *  long enough to look at the size you just chose against the actual photo,
 *  short enough not to be mistaken for something painted. */
const SIZING_PREVIEW_LINGER_MS = 450;
/** Backstop for a gesture the system cancels before onChangeEnd fires. */
const SIZING_PREVIEW_TIMEOUT_MS = 2500;
const STAGE_SIDE_MARGIN = 12;

interface BrushMaskScreenProps {
  imageUri: string;
  sourceWidth: number;
  sourceHeight: number;
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  crop: NormalisedRect | null;
  adjustColorMatrix: SharedValue<number[]>;
  initialStrokes: MaskStroke[];
  initialRedoStack: MaskStroke[];
  onDone: (result: { strokes: MaskStroke[]; redoStack: MaskStroke[] }) => void;
  onCancel: () => void;
}

export function BrushMaskScreen({
  imageUri,
  sourceWidth,
  sourceHeight,
  rotate,
  flipH,
  flipV,
  crop,
  adjustColorMatrix,
  initialStrokes,
  initialRedoStack,
  onDone,
  onCancel,
}: BrushMaskScreenProps) {
  const insets = useSafeAreaInsets();
  const image = useImage(imageUri);

  // Lazy initializer: read once, on this mount, deliberately ignoring later
  // prop changes — see this file's header on why "draft, then commit or
  // discard" needs exactly that.
  const [history, setHistory] = useState<MaskHistoryState>(() => ({
    strokes: initialStrokes,
    redoStack: initialRedoStack,
  }));
  const [diameter, setDiameter] = useState(DEFAULT_BRUSH_DIAMETER);
  // True while the size slider is being dragged, which is the whole window in
  // which a preview is useful. Set from onChange rather than a start callback
  // (ValueSlider has no onChangeStart) and cleared from onChangeEnd, which
  // fires on pan end, on tap and on an accessibility step. The timeout is the
  // backstop: a gesture cancelled by the system never reaches onEnd, and a
  // preview circle stuck on the photo would look like part of the mask.
  const [sizing, setSizing] = useState(false);
  const sizingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markSizing = useCallback(() => {
    setSizing(true);
    if (sizingTimeout.current) clearTimeout(sizingTimeout.current);
    sizingTimeout.current = setTimeout(() => setSizing(false), SIZING_PREVIEW_TIMEOUT_MS);
  }, []);

  const endSizing = useCallback(() => {
    if (sizingTimeout.current) clearTimeout(sizingTimeout.current);
    sizingTimeout.current = setTimeout(() => setSizing(false), SIZING_PREVIEW_LINGER_MS);
  }, []);

  useEffect(
    () => () => {
      if (sizingTimeout.current) clearTimeout(sizingTimeout.current);
    },
    []
  );
  const [erase, setErase] = useState(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });

  const onStageLayout = useCallback((e: LayoutChangeEvent) => {
    setStageSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height });
  }, []);

  const box = computeStageBox(
    sourceWidth,
    sourceHeight,
    Math.max(0, stageSize.width - STAGE_SIDE_MARGIN * 2),
    stageSize.height
  );

  const isRotated = rotate === 90 || rotate === 270;
  const imgW = isRotated ? box.height : box.width;
  const imgH = isRotated ? box.width : box.height;
  const imgX = isRotated ? (box.width - box.height) / 2 : 0;
  const imgY = isRotated ? (box.height - box.width) / 2 : 0;
  const fullW = crop ? imgW / crop.width : imgW;
  const fullH = crop ? imgH / crop.height : imgH;
  const fullX = crop ? imgX - crop.x * fullW : imgX;
  const fullY = crop ? imgY - crop.y * fullH : imgY;

  // brushRadius (MaskCanvas.tsx's prop, despite the name — see that file's
  // own header) is a fraction of the stage WIDTH that, multiplied back by
  // it, gives the stroke's actual pixel diameter. The size slider below
  // works in real points (8-120pt, per the design), so convert once here
  // rather than push px math into MaskCanvas.
  const brushRadiusFraction = box.width > 0 ? diameter / box.width : 0;

  const previewDotSize =
    PREVIEW_DOT_MIN +
    ((diameter - MIN_BRUSH_DIAMETER) / (MAX_BRUSH_DIAMETER - MIN_BRUSH_DIAMETER)) *
      (PREVIEW_DOT_MAX - PREVIEW_DOT_MIN);

  const handleStrokeComplete = useCallback((stroke: MaskStroke) => {
    setHistory((h) => commitStroke(h, stroke));
  }, []);

  const canUndo = history.strokes.length > 0;
  const canRedo = history.redoStack.length > 0;

  const handleDone = useCallback(() => {
    onDone({ strokes: [...history.strokes], redoStack: [...history.redoStack] });
  }, [onDone, history]);

  return (
    <View style={styles.root}>
      <View style={{ paddingTop: insets.top }}>
      <View style={styles.header}>
        <TextButton
          label="Cancel"
          variant="row"
          color={colors.boneSecondary}
          accessibilityHint="Discards what you've painted this session and returns to the editor"
          onPress={onCancel}
        />
        <AppText variant="creditPill" color={colors.boneSecondary}>
          BRUSH THE AREA
        </AppText>
        <TextButton
          label="Done"
          variant="row"
          color={colors.ember}
          accessibilityHint="Keeps the painted area and returns to the editor with the keyboard up"
          onPress={handleDone}
        />
      </View>
      </View>

      <View style={styles.stageArea} onLayout={onStageLayout}>
        {stageSize.width > 0 && stageSize.height > 0 && (
          <View style={[styles.stageBox, { width: box.width, height: box.height }]}>
            <Canvas style={{ width: box.width, height: box.height }}>
              {image && (
                <Group
                  origin={{ x: box.width / 2, y: box.height / 2 }}
                  transform={[
                    { scaleX: flipH ? -1 : 1 },
                    { scaleY: flipV ? -1 : 1 },
                    { rotate: (rotate * Math.PI) / 180 },
                  ]}
                >
                  <Group clip={Skia.XYWHRect(imgX, imgY, imgW, imgH)}>
                    <SkiaImage image={image} x={fullX} y={fullY} width={fullW} height={fullH} fit="contain">
                      <ColorMatrix matrix={adjustColorMatrix} />
                    </SkiaImage>
                  </Group>
                </Group>
              )}
            </Canvas>

            <MaskCanvas
              width={box.width}
              height={box.height}
              masking
              dimBackground
              showCursor
              previewCursor={sizing}
              brushRadius={brushRadiusFraction}
              erase={erase}
              strokes={history.strokes as MaskStroke[]}
              onStrokeComplete={handleStrokeComplete}
            />

            <View style={styles.undoRedoRow}>
              <GlassButton
                blurKey="headerCircle"
                tint={colors.tray}
                size={38}
                radius={radii.card}
                accessibilityLabel="Undo last stroke"
                accessibilityState={{ disabled: !canUndo }}
                onPress={() => canUndo && setHistory(undoStroke)}
              >
                <UndoIcon size={16} color={canUndo ? colors.bone : colors.boneDisabled} />
              </GlassButton>
              <GlassButton
                blurKey="headerCircle"
                tint={colors.tray}
                size={38}
                radius={radii.card}
                accessibilityLabel="Redo last undone stroke"
                accessibilityState={{ disabled: !canRedo }}
                onPress={() => canRedo && setHistory(redoStroke)}
              >
                <RedoIcon size={16} color={canRedo ? colors.bone : colors.boneDisabled} />
              </GlassButton>
            </View>
          </View>
        )}
      </View>

      <View style={[styles.bottomControls, { paddingBottom: 12 + insets.bottom }]}>
        <View style={styles.sizeRow}>
          <AppText variant="adjustParam" color={colors.boneSecondary}>
            SIZE
          </AppText>
          <View style={styles.sizeSlider}>
            <ValueSlider
              label="Brush size"
              value={diameter}
              min={MIN_BRUSH_DIAMETER}
              max={MAX_BRUSH_DIAMETER}
              onChange={(next) => {
                setDiameter(next);
                markSizing();
              }}
              onChangeEnd={endSizing}
              valueText={`${Math.round(diameter)} points`}
              accessibilityHint="Sets how wide your finger paints on the photo"
              // Brush diameter is a pure magnitude (8-120pt) with no zero
              // inside its own range — see ValueSlider.tsx's own doc on why
              // the default zero-anchored fill overflows the track here.
              anchorFillToZero={false}
            />
          </View>
          {/* The design specifies a fixed 26pt dashed circle here. It is
              scaled instead, because a reference dot that never changes tells
              you nothing about the size you are choosing. It is a PROPORTION,
              not a 1:1 preview — 120pt of brush will not fit in a control row
              — so it reads as "small/large within the range" while the circle
              MaskCanvas draws on the photo (previewCursor) is the true-size
              one. Its footprint is fixed at the maximum so the slider beside
              it does not resize as the dot grows. */}
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.sizePreviewSlot}
          >
            <View
              style={[
                styles.sizePreview,
                { width: previewDotSize, height: previewDotSize, borderRadius: previewDotSize / 2 },
              ]}
            />
          </View>
        </View>

        <View style={styles.toolRow}>
          <View style={styles.segmented}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Brush"
              accessibilityState={{ selected: !erase }}
              onPress={() => setErase(false)}
              style={[styles.segment, !erase && styles.segmentSelected]}
            >
              <AppText variant="label" color={!erase ? colors.bone : colors.boneDisabled}>
                Brush
              </AppText>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Erase"
              accessibilityState={{ selected: erase }}
              onPress={() => setErase(true)}
              style={[styles.segment, erase && styles.segmentSelected]}
            >
              <AppText variant="label" color={erase ? colors.bone : colors.boneDisabled}>
                Erase
              </AppText>
            </Pressable>
          </View>
          <View style={styles.toolRowSpacer} />
          <TextButton
            label="Clear"
            variant="label"
            color={colors.ember}
            accessibilityHint="Removes everything painted so far in this session"
            accessibilityState={{ disabled: history.strokes.length === 0 }}
            onPress={() => setHistory(clearMaskHistory())}
          />
        </View>

        <AppText variant="fine" color={colors.boneDisabled}>
          Paint roughly — edges are cleaned up for you.
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  header: {
    height: HEADER_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  stageArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STAGE_SIDE_MARGIN,
  },
  stageBox: {
    borderRadius: radii.button, // 16 — 24 in the design's own spec, but this app's own token for a stage box is 16 everywhere else (PhotoStage.tsx); consistency with the rest of the editor wins over a literal match
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  undoRedoRow: {
    position: 'absolute',
    top: 12,
    right: 12,
    flexDirection: 'row',
    gap: 8,
  },
  bottomControls: {
    paddingHorizontal: 12,
    paddingTop: 12,
    gap: 14,
  },
  sizeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 4,
  },
  sizeSlider: {
    flex: 1,
  },
  sizePreviewSlot: {
    width: PREVIEW_DOT_MAX,
    height: PREVIEW_DOT_MAX,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sizePreview: {
    borderWidth: 1.5,
    borderColor: colors.boneDisabled,
    borderStyle: 'dashed',
  },
  toolRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  segmented: {
    flexDirection: 'row',
    gap: 2,
    padding: 3,
    borderRadius: radii.input,
    backgroundColor: colors.fieldFill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
  },
  segment: {
    minHeight: 36,
    paddingHorizontal: 16,
    borderRadius: radii.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentSelected: {
    backgroundColor: colors.fillDark,
  },
  toolRowSpacer: {
    flex: 1,
  },
});
