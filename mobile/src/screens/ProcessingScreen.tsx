// mobile/src/screens/ProcessingScreen.tsx
//
// Step 27 (visual) + Step 29 (the generate flow, wired). This screen OWNS
// the submit -> poll -> result round trip against ai/service.ts's
// AiEditService — not a timer, and not EditorScreen.tsx, which only does the
// LOCAL part (validate the prompt, build the mask, navigate here). See this
// screen's own useEffect below for the full state machine.
//
// The user's own photo, dimmed (brightness .6 / saturate .75, composed as
// one static Skia ColorMatrix — no adjust pipeline involvement, this is a
// fixed "processing" look, not the live adjust filter), with a warm light
// sweep drawn in Skia (`mix-blend-mode: screen` has no RN View equivalent,
// so it's a <Rect>+<LinearGradient> with blendMode="screen", translated
// across the box on a loop). Below: three stage rows advancing from the
// REAL submit/poll state machine, never a fixed timer. No percentage, no
// spinner — the design is explicit about both.
import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { File } from 'expo-file-system';
import { v4 as uuidv4 } from 'uuid';
import { Canvas, ColorMatrix, Group, Image as SkiaImage, Rect, LinearGradient, Skia, useImage, vec } from '@shopify/react-native-skia';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { colors, white } from '../design';
import { shadow } from '../design/elevation';
import { stage as stageLayout, gutter } from '../design/layout';
import { curve, duration } from '../design/motion';
import { AppText } from '../design/components/AppText';
import type { RootStackParamList } from '../app/routes';
import type { ImageVersion } from '../domain/types';
import { stageRelativePath } from '../domain/selectors';
import { readProjectDocument, resolveProjectPath, writeDerivative, writeProjectDocument, writeVersionFile } from '../persistence/projectFiles';
import { generateDerivatives } from '../persistence/thumbnails';
import { upsertSummary } from '../persistence/projectIndex';
import { useProjectStore } from '../state/projectStore';
import { useGenerationStore } from '../state/generationStore';
import { useEntitlementStore } from '../state/entitlementStore';
import { aiEditService } from '../ai/service';
import type { AiFailure } from '../ai/types';
import { computeStageBox } from '../imaging/stageGeometry';
import { useReduceMotionEnabled } from '../platform/reduceMotion';
import { EDIT_CREDIT_COST } from '../commerce/pricing';
import { templateFor } from '../domain/styleCatalog';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { useTemplateSessionStore } from '../state/templateSessionStore';

type Props = NativeStackScreenProps<RootStackParamList, 'Processing'>;

const STAGE_LABELS = ['Understanding your request', 'Editing your photo', 'Finishing touches'] as const;

/** Design/design_handoff_template_upload_flow 1p: a template run names its
 *  own middle step ("Applying Fluted glass"). */
function templateStageLabels(generatingStep: string): readonly string[] {
  return ['Reading your photo', generatingStep, 'Finishing touches'];
}

// Static — this is a fixed "processing" look, not the live per-project
// adjust filter, so it never needs to be a SharedValue. Derived by hand from
// the same Rec.709 saturation formula rendering/colorMatrix.ts already uses
// (lumR/lumG/lumB), scaled by a flat 0.6 brightness: since the saturation
// matrix's own offset column is zero, "brightness then saturate" collapses
// to just scaling the 3x3 RGB block by the brightness factor — see this
// screen's own note where it's used.
function buildDimMatrix(brightness: number, saturation: number): number[] {
  const lumR = 0.2126;
  const lumG = 0.7152;
  const lumB = 0.0722;
  const s = (v: number) => v * brightness;
  return [
    s(lumR + (1 - lumR) * saturation), s(lumG * (1 - saturation)), s(lumB * (1 - saturation)), 0, 0,
    s(lumR * (1 - saturation)), s(lumG + (1 - lumG) * saturation), s(lumB * (1 - saturation)), 0, 0,
    s(lumR * (1 - saturation)), s(lumG * (1 - saturation)), s(lumB + (1 - lumB) * saturation), 0, 0,
    0, 0, 0, 1, 0,
  ];
}
const DIM_MATRIX = buildDimMatrix(0.6, 0.75);

type StageState = 'active' | 'done' | 'pending';

/** The dot's opacity (breathing / solid / 22%) and the label's colour are
 *  the ONLY difference between the three rows — there is no percentage and
 *  no spinner by design (see this file's header), so a screen reader has
 *  nothing to go on unless each row says which of the three it is. */
const STAGE_STATE_SUFFIX: Record<StageState, string> = {
  active: 'in progress',
  done: 'done',
  pending: 'not started',
};

function StageDot({ state }: { state: StageState }) {
  const breathe = useSharedValue(0.35);
  useEffect(() => {
    if (state === 'active') {
      breathe.value = withRepeat(withTiming(1, { duration: 750, easing: Easing.inOut(Easing.quad) }), -1, true);
    } else {
      breathe.value = 1;
    }
  }, [state, breathe]);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: state === 'pending' ? 0.22 : state === 'active' ? breathe.value : 1,
  }));
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.dot, animatedStyle]}
    />
  );
}

function StageRow({ label, state }: { label: string; state: StageState }) {
  const color = state === 'pending' ? white(0.22) : state === 'done' ? colors.boneDisabled : colors.bone;
  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${label}, ${STAGE_STATE_SUFFIX[state]}`}
      accessibilityState={{ busy: state === 'active' }}
      style={styles.stageRow}
    >
      <StageDot state={state} />
      <AppText variant="secondary" color={color}>
        {label}
      </AppText>
    </View>
  );
}

function ProcessingSweep({ width, height }: { width: number; height: number }) {
  const x = useSharedValue(-0.6);
  useEffect(() => {
    x.value = withRepeat(withTiming(1.6, { duration: duration.sweep, easing: curve.sweep }), -1, false);
  }, [x]);
  const sweepStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value * width }],
  }));
  const sweepWidth = width * 0.6;
  return (
    <Animated.View
      // Pure ornament: a warm light sweep looping across the photo.
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, sweepStyle]}
    >
      <Canvas style={{ width: sweepWidth, height }}>
        <Rect x={0} y={0} width={sweepWidth} height={height} blendMode="screen">
          <LinearGradient
            start={vec(0, 0)}
            end={vec(sweepWidth, 0)}
            colors={['rgba(255,196,140,0)', 'rgba(255,196,140,0.28)', 'rgba(255,196,140,0)']}
          />
        </Rect>
      </Canvas>
    </Animated.View>
  );
}

export function ProcessingScreen({ route, navigation }: Props) {
  const { projectId, sourceVersionId, prompt, mask, quality, referenceImageUris, referenceRole, template, label } =
    route.params;
  const templateStyle = useStyleCatalogStore((s) => (template ? s.styleById(template.styleId) : undefined));
  const stageLabels = template
    ? templateStageLabels(templateStyle ? templateFor(templateStyle).generatingStep : `Applying ${template.name}`)
    : STAGE_LABELS;
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotionEnabled();
  const project = useProjectStore((s) => s.current);
  const createProject = useProjectStore((s) => s.createProject);
  const stage = useGenerationStore((s) => s.stage);
  const startGeneration = useGenerationStore((s) => s.start);
  const advance = useGenerationStore((s) => s.advance);
  const failGeneration = useGenerationStore((s) => s.fail);
  const resetGeneration = useGenerationStore((s) => s.reset);

  const [boxSize, setBoxSize] = useState({ width: 0, height: 0 });
  const settledRef = useRef(false);

  useEffect(() => {
    if (project?.id === projectId) return;
    readProjectDocument(projectId).then((loaded) => {
      if (loaded) createProject(loaded);
    });
  }, [projectId, project?.id, createProject]);

  useEffect(() => {
    settledRef.current = false;
    startGeneration({ projectId, sourceVersionId, prompt, mask, quality });

    let cancelled = false;
    const startedAt = Date.now();

    function goToError(failure: AiFailure) {
      if (cancelled) return;
      settledRef.current = true;
      failGeneration(failure);
      if (template) {
        // "On failure, return to the previous screen with state intact and
        // an inline error" — the upload screen or the guided editor is
        // still mounted underneath, with every blank and attachment as the
        // user left it, so going back IS keeping the state. Losing the
        // connection needs no error of its own: the offline banner says it.
        useTemplateSessionStore.getState().setGenerationError(
          failure.kind === 'offline' ? null : { origin: template.origin, message: failure.message }
        );
        resetGeneration();
        navigation.goBack();
        return;
      }
      navigation.replace('Error', {
        projectId,
        sourceVersionId,
        prompt,
        mask,
        quality,
        referenceImageUris: referenceImageUris ?? [],
        message: failure.message,
        retryable: failure.retryable,
        creditConsumed: failure.creditConsumed,
      });
    }

    function asAiFailure(e: unknown): AiFailure {
      if (e && typeof e === 'object' && 'kind' in e && 'message' in e) return e as AiFailure;
      return { kind: 'server', message: 'Something went wrong.', creditConsumed: false, retryable: true };
    }

    async function pollUntilDone(editId: string, delayMs: number, signal: AbortSignal): Promise<void> {
      if (cancelled) return;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (cancelled) return;
      const polled = await aiEditService.poll(editId, signal);
      if (polled.stage === 0) advance('preparing');
      else if (polled.stage === 1) advance('generating');
      else if (polled.stage === 2) advance('saving');
      if (polled.status === 'succeeded' || polled.status === 'failed') {
        await finish(editId, signal);
        return;
      }
      await pollUntilDone(editId, polled.pollAfterMs, signal);
    }

    async function finish(editId: string, signal: AbortSignal): Promise<void> {
      const outcome = await aiEditService.result(editId, signal);
      if (cancelled) return;

      const versionId = uuidv4();
      const versionPath = writeVersionFile(projectId, versionId, outcome.imageUrl, 'jpg');
      const { thumb, card, stage } = await generateDerivatives(outcome.imageUrl, outcome.width, outcome.height);
      const thumbPath = writeDerivative(projectId, versionId, 'thumb', thumb.uri);
      const cardPath = writeDerivative(projectId, versionId, 'card', card.uri);
      const stagePath = writeDerivative(projectId, versionId, 'stage', stage.uri);
      const byteSize = new File(resolveProjectPath(projectId, versionPath)).size;

      const newVersion: ImageVersion = {
        id: versionId,
        kind: 'ai_edit',
        parentId: sourceVersionId,
        path: versionPath,
        thumbPath,
        cardPath,
        stagePath,
        width: outcome.width,
        height: outcome.height,
        byteSize,
        mimeType: 'image/jpeg',
        createdAt: Date.now(),
        label: label ?? prompt,
        hadMask: mask !== null,
        ...(template
          ? { template: { styleId: template.styleId, name: template.name, imageCount: template.imageCount } }
          : {}),
        provenance: {
          // The client's own idempotency key, not `editId` — for the HTTP
          // provider those are two different values (the server mints its
          // own edit id; only the mock provider reuses one as the other).
          requestId: useGenerationStore.getState().idempotencyKey ?? editId,
          promptVersion: 'mock-v1',
          latencyMs: Date.now() - startedAt,
          creditCost: quality === 'high' ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard,
        },
        prunedAt: null,
        // A real server id only from the HTTP provider — see EditOutcome's
        // doc. The mock's outcome.versionRemoteId is always null, so a
        // mock-generated version is honestly reported as never synced.
        remoteId: outcome.versionRemoteId,
        syncState: outcome.versionRemoteId ? 'synced' : 'local',
      };

      useProjectStore.getState().appendVersion(newVersion);
      const updated = useProjectStore.getState().current!;
      writeProjectDocument(updated);
      await upsertSummary(updated);
      useEntitlementStore.getState().applyServerBalance(outcome.creditsRemaining);

      if (cancelled) return;
      settledRef.current = true;
      resetGeneration();
      if (template) {
        useTemplateSessionStore.getState().setLastResult({ versionId, request: route.params });
      }
      navigation.replace('Result', { projectId });
    }

    async function run() {
      try {
        const current = useProjectStore.getState().current;
        const sourceVersion = current?.versions.find((v) => v.id === sourceVersionId);
        if (!current || !sourceVersion) {
          goToError(asAiFailure(null));
          return;
        }

        const generation = useGenerationStore.getState();
        const idempotencyKey = generation.idempotencyKey!;
        const abort = generation.abort!;
        const imageUri = resolveProjectPath(projectId, sourceVersion.path);

        const job = await aiEditService.submit(
          {
            projectId,
            sourceVersionId,
            imageUri,
            prompt,
            mask,
            quality,
            referenceImageUris: referenceImageUris ?? [],
            referenceRole,
            idempotencyKey,
            projectRemoteId: current.remoteId,
            sourceVersionRemoteId: sourceVersion.remoteId,
            sourceMimeType: sourceVersion.mimeType,
            sourceWidth: sourceVersion.width,
            sourceHeight: sourceVersion.height,
          },
          abort.signal
        );
        if (job.resolvedProjectRemoteId || job.resolvedSourceVersionRemoteId) {
          useProjectStore.getState().applyRemoteSync({
            projectRemoteId: job.resolvedProjectRemoteId,
            versionId: sourceVersionId,
            versionRemoteId: job.resolvedSourceVersionRemoteId,
          });
          writeProjectDocument(useProjectStore.getState().current!);
        }
        // job.editId, not idempotencyKey: the server's edit id and the
        // client's idempotency key are different values for the HTTP
        // provider (only the mock provider happens to reuse one as the
        // other) — polling with the wrong one 404s every request.
        await pollUntilDone(job.editId, job.pollAfterMs, abort.signal);
      } catch (e) {
        const failure = asAiFailure(e);
        if (failure.kind === 'quota') {
          settledRef.current = true;
          useEntitlementStore.getState().applyServerBalance(0);
          resetGeneration();
          navigation.replace('Paywall');
        } else {
          goToError(failure);
        }
      }
    }

    run();

    return () => {
      cancelled = true;
      if (!settledRef.current) {
        useGenerationStore.getState().cancel();
      }
    };
    // Intentionally runs once per mount — a fresh Processing screen instance
    // is pushed/replaced for every distinct request (see EditorScreen's
    // handleGenerate and ErrorScreen's "Try again"), so route.params never
    // changes under an already-mounted instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, sourceVersionId, prompt, mask, quality]);

  const sourceVersion = project?.versions.find((v) => v.id === sourceVersionId);
  // Stage tier: this is the blurred backdrop behind the progress ring, not
  // the bytes that get generated from. `imageUri` above — the one handed to
  // aiEditService.submit — stays on `.path` and must.
  const image = useImage(sourceVersion ? resolveProjectPath(projectId, stageRelativePath(sourceVersion)) : null);

  // Same crop/rotate-aware aspect as EditorScreen.tsx/ResultScreen.tsx —
  // geometry is per-project and always expressed relative to project.source
  // (the original import), never the specific version being displayed. Kept
  // consistent here purely so this screen's box doesn't visibly change
  // shape versus the Editor screen the user just came from.
  const crop = project?.geometry.crop ?? null;
  const rotate = project?.geometry.rotate ?? 0;
  const flipH = project?.geometry.flipH ?? false;
  const flipV = project?.geometry.flipV ?? false;
  const rotated = rotate === 90 || rotate === 270;
  const croppedWidth = project ? (crop ? crop.width * project.source.width : project.source.width) : 0;
  const croppedHeight = project ? (crop ? crop.height * project.source.height : project.source.height) : 0;
  const stageSourceWidth = rotated ? croppedHeight : croppedWidth;
  const stageSourceHeight = rotated ? croppedWidth : croppedHeight;

  const box =
    stageSourceWidth > 0 && boxSize.width > 0
      ? computeStageBox(stageSourceWidth, stageSourceHeight, boxSize.width, boxSize.height)
      : { width: 0, height: 0 };

  const imgW = rotated ? box.height : box.width;
  const imgH = rotated ? box.width : box.height;
  const imgX = rotated ? (box.width - box.height) / 2 : 0;
  const imgY = rotated ? (box.height - box.width) / 2 : 0;
  const fullW = crop ? imgW / crop.width : imgW;
  const fullH = crop ? imgH / crop.height : imgH;
  const fullX = crop ? imgX - crop.x * fullW : imgX;
  const fullY = crop ? imgY - crop.y * fullH : imgY;

  return (
    <View style={[styles.container, { paddingTop: insets.top + stageLayout.padTop, paddingBottom: insets.bottom + gutter.processing }]}>
      <View
        accessible
        accessibilityRole="image"
        accessibilityLabel="Your photo, being edited"
        style={styles.photoArea}
        onLayout={(e) => setBoxSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      >
        {box.width > 0 && (
          <View style={[styles.photoBox, { width: box.width, height: box.height }]}>
            <View style={styles.photoClip}>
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
                        <ColorMatrix matrix={DIM_MATRIX} />
                      </SkiaImage>
                    </Group>
                  </Group>
                )}
              </Canvas>
              {!reduceMotion && <ProcessingSweep width={box.width} height={box.height} />}
            </View>
            {/* 1p: the reference, tilted over the photo's corner — both
                inputs are visibly being used. */}
            {template && referenceImageUris[0] ? (
              <View style={styles.referenceThumb} pointerEvents="none">
                <Image
                  source={{ uri: referenceImageUris[0] }}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  accessibilityIgnoresInvertColors
                />
              </View>
            ) : null}
          </View>
        )}
      </View>

      <View style={styles.footer}>
        <AppText
          variant="processingTitle"
          color={colors.bone}
          style={styles.title}
          accessibilityRole="header"
        >
          Creating your edit
        </AppText>
        {/* These three rows advance from the real submit/poll state machine
            while the user waits, with no other progress indicator on the
            screen — so the list has to announce itself as it changes rather
            than waiting to be re-read. `polite` is the Android half;
            `accessibilityLiveRegion` has no iOS equivalent, which is why
            each row also states its own status in its name (StageRow). */}
        <View accessibilityLiveRegion="polite" style={styles.stages}>
          {stageLabels.map((stageLabel, i) => (
            <StageRow
              key={stageLabel}
              label={stageLabel}
              state={i < stage ? 'done' : i === stage ? 'active' : 'pending'}
            />
          ))}
        </View>
        <AppText variant="procFooter" color={colors.boneSecondary} style={styles.footerNote}>
          YOUR ORIGINAL IS KEPT UNTOUCHED
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.stageAlt,
    paddingHorizontal: gutter.processing,
  },
  photoArea: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoBox: {
    borderRadius: stageLayout.radius,
    boxShadow: shadow.processingStage,
    backgroundColor: colors.photoBox,
    borderWidth: 1,
    borderColor: 'rgba(255,196,140,0.2)',
  } as ViewStyle,
  photoClip: {
    flex: 1,
    borderRadius: stageLayout.radius,
    overflow: 'hidden',
  },
  footer: {
    gap: 20,
    paddingBottom: 8,
  },
  title: {
    textAlign: 'center',
  },
  stages: {
    gap: 12,
    alignSelf: 'center',
  },
  stageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.ember,
  },
  footerNote: {
    textAlign: 'center',
  },
  referenceThumb: {
    position: 'absolute',
    right: -10,
    bottom: -14,
    width: 74,
    height: 98,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.stage,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
    transform: [{ rotate: '4deg' }],
    boxShadow: '0px 8px 24px rgba(0,0,0,0.45)',
  } as ViewStyle,
});
