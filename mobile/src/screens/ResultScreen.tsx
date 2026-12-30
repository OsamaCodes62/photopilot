// mobile/src/screens/ResultScreen.tsx
//
// Step 28. Result is EditorScreen.tsx's sibling, not a fresh design: same
// floating header (back circle, centre VERSION n OF m label, kebab), same
// live-adjustment shared-value plumbing (read-only here — there is no
// Adjust sheet on this screen, adjustments are only ever applied, never
// changed), same historyRows shape, same Scrim+BottomSheet host mounting
// History/Menu/Refine.
//
// Deliberately NOT PhotoStage.tsx: that component's own comparing/masking/
// zoom/version-chip machinery all exists for Editor's mid-edit states this
// screen doesn't have. Instead this composes BeforeAfterSlider.tsx directly
// inside a plain centered box. The card chrome (radius stage.radius,
// shadow.photoStage, colors.photoBox) used to be duplicated here as a
// box/clip wrapper around it; it now belongs to the slider's own panes,
// because those panes turn with the photo and a wrapper around them would
// clip a turned card back to its unrotated rectangle. The one piece of
// PhotoStage worth keeping is its look, not its state machine. `dividerEnabled` is always true here (no
// compareOn toggle to gate it) — comparing before/after IS this screen's
// whole point, unlike Editor where it's opt-in.
//
// The stage area measures itself via onLayout rather than useStageLayout:
// that hook's bottomInset/topInset math exists entirely to make room for
// Editor's Adjust/More-tools sheets and the keyboard, neither of which
// this screen has.
//
// BeforeAfterSlider is keyed on the active version's id so switching
// versions (a rail tap, Undo, or a History "Go back") fully remounts it —
// that's what resets its internal `cmp` divider back to its own 52%
// default on every version change, with no prop needed on the component
// itself for it.
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { bone, colors, radii, touch, white } from '../design';
import { stage } from '../design/layout';
import { TOP_INSET } from '../imaging/stageLayout';
import { AppText } from '../design/components/AppText';
import { BottomSheet } from '../design/components/BottomSheet';
import { GlassButton } from '../design/components/GlassButton';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { Scrim } from '../design/components/Scrim';
import { TextButton } from '../design/components/TextButton';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { KebabIcon } from '../design/icons/kebab';
import { CompareIcon } from '../design/icons/compare';
import { SparkleIcon } from '../design/icons/sparkle';
import { useAdjustColorMatrix } from '../imaging/adjustFilter';
import { BeforeAfterSlider } from '../imaging/BeforeAfterSlider';
import { computeStageBox } from '../imaging/stageGeometry';
import { useStickyImage } from '../imaging/useStickyImage';
import { warmImages } from '../imaging/decodedImageCache';
import { VersionRail } from '../imaging/VersionRail';
import { activeVersion, editCount, originalVersion, stageRelativePath, versionLabel } from '../domain/selectors';
import { useSavePhoto } from '../imaging/useSavePhoto';
import { useSharePhoto } from '../imaging/useSharePhoto';
import { adsConfigured } from '../commerce/ads';
import { reportGeneratedContent } from '../commerce/generatedContentReports';
import { useEntitlementStore } from '../state/entitlementStore';
import { useToastStore } from '../state/toastStore';
import { gcPrunedVersionFiles, readProjectDocument, resolveProjectPath } from '../persistence/projectFiles';
import { deleteRemoteVersion } from '../ai/projectDeletion';
import { HistorySheet } from '../sheets/HistorySheet';
import type { HistoryRowData } from '../sheets/HistorySheet';
import { MenuSheet } from '../sheets/MenuSheet';
import { SHEET_TITLE } from '../sheets/types';
import type { SheetKind } from '../sheets/types';
import { useProjectStore } from '../state/projectStore';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { useTemplateSessionStore } from '../state/templateSessionStore';
import type { VersionTemplate } from '../domain/types';
import type { RootStackParamList } from '../app/routes';

type Props = NativeStackScreenProps<RootStackParamList, 'Result'>;

export function ResultScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const project = useProjectStore((s) => s.current);
  const createProject = useProjectStore((s) => s.createProject);
  const goToVersion = useProjectStore((s) => s.goToVersion);
  const resetAdjustments = useProjectStore((s) => s.resetAdjustments);
  const deleteVersion = useProjectStore((s) => s.deleteVersion);

  const [activeSheet, setActiveSheet] = useState<SheetKind | null>(null);
  // The split starts OFF. Landing on a 50/50 divider makes the result you
  // just waited for arrive half-covered by the photo it replaced — the first
  // thing this screen should show is the thing that was generated. The
  // divider is now something you ask for (the header toggle, same control
  // and same icon as the editor's), and long-press-to-peek at the original
  // works either way without asking for anything (BeforeAfterSlider's `hold`
  // gesture is deliberately not gated on dividerEnabled).
  const [compareOn, setCompareOn] = useState(false);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  // Bake, hand to the OS, toast the outcome — shared with the editor kebab's
  // own Save row, which is the only way out of the app for an edit that
  // never generated anything. There is deliberately no spinner and no
  // blocking overlay while it runs: README §11 says success is a toast, not
  // a screen, and the wait is not a screen either.
  const { saving, save } = useSavePhoto();
  const { sharing, share } = useSharePhoto();
  const requiresSaveAd = useEntitlementStore((s) => !s.subscribed) && adsConfigured();
  const showToast = useToastStore((s) => s.show);
  // Design/design_handoff_profile 4d2: a run started from Profile's
  // "Generate with AI" swaps Save for "Set as profile photo".
  const sessionPurpose = useTemplateSessionStore((s) => s.purpose);
  const sessionStyleId = useTemplateSessionStore((s) => s.styleId);

  // Load the project if it isn't already the one open (e.g. deep-linked, or
  // landing here straight from Processing).
  useEffect(() => {
    if (project?.id === route.params.projectId) return;
    readProjectDocument(route.params.projectId).then((loaded) => {
      if (loaded) createProject(loaded);
    });
  }, [route.params.projectId, project?.id, createProject]);

  const brightness = useSharedValue(0);
  const contrast = useSharedValue(0);
  const highlights = useSharedValue(0);
  const shadows = useSharedValue(0);
  const saturation = useSharedValue(0);
  const vibrance = useSharedValue(0);
  const warmth = useSharedValue(0);
  const tint = useSharedValue(0);
  const sharpness = useSharedValue(0);

  useEffect(() => {
    if (!project) return;
    brightness.value = project.adjustments.brightness;
    contrast.value = project.adjustments.contrast;
    highlights.value = project.adjustments.highlights ?? 0;
    shadows.value = project.adjustments.shadows ?? 0;
    saturation.value = project.adjustments.saturation;
    vibrance.value = project.adjustments.vibrance ?? 0;
    warmth.value = project.adjustments.warmth;
    tint.value = project.adjustments.tint ?? 0;
    sharpness.value = project.adjustments.sharpness;
  }, [project, brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness]);

  const adjustColorMatrix = useAdjustColorMatrix({
    brightness,
    contrast,
    highlights,
    shadows,
    saturation,
    vibrance,
    warmth,
    tint,
    sharpness,
  });

  const historyRows: HistoryRowData[] = useMemo(() => {
    if (!project) return [];
    return project.versions
      .filter((v) => v.prunedAt === null)
      .map((v, i) => ({
        id: v.id,
        thumbUri: resolveProjectPath(project.id, v.thumbPath),
        label: i === 0 ? 'Original' : v.label,
        meta: i === 0 ? 'KEPT FOREVER' : `STEP ${i} · JUST NOW`,
        isCurrent: i === project.activeVersionIndex,
        canDelete: i !== 0,
      }));
  }, [project]);

  // Same confirm-then-delete shape as EditorScreen.tsx's own handler — kept
  // separate rather than shared because the two screens' surrounding state
  // (masking, sheets, navigation) differ enough that a shared hook would
  // need most of its inputs threaded through anyway.
  const handleDeleteVersion = (versionId: string) => {
    if (!project) return;
    const version = project.versions.find((v) => v.id === versionId);
    if (!version) return;

    Alert.alert('Delete this step?', 'This step is removed from your edit history. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          deleteVersion(versionId);
          const updated = useProjectStore.getState().current;
          if (updated) gcPrunedVersionFiles(updated);
          deleteRemoteVersion(project.remoteId, version.remoteId).catch(() => {
            Alert.alert(
              'Removed on this device',
              "This step is gone from your history, but we couldn't confirm it was removed from our servers."
            );
          });
        },
      },
    ]);
  };

  // Above the `!project` guard: hooks have to run in the same order every
  // render. Both resolve to null until there is a project, which is exactly
  // what useStickyImage does with a null uri anyway.
  // The STAGE tier, not the full-resolution file (ADR-003 §C6 A1). The box
  // these are drawn into is ~1120x1680px at 3x; the original can be 4032px
  // wide, and every cost — decode, CPU memory, GPU texture budget — scales
  // with pixels that cannot be displayed. Save and Share deliberately do not
  // come through here.
  const beforeUri = project ? resolveProjectPath(project.id, stageRelativePath(originalVersion(project))) : null;
  const afterUri = project ? resolveProjectPath(project.id, stageRelativePath(activeVersion(project))) : null;
  const beforeImage = useStickyImage(beforeUri);
  const afterImage = useStickyImage(afterUri);

  // Decode every version of this project in the background, so stepping
  // along the rail is a cache hit rather than a 200-270ms decode. Bounded by
  // the cache itself (decodedImageCache.ts), sequential so it never competes
  // with the decode the user is actually waiting on, and re-run when the
  // version list grows — a generation appends one.
  //
  // Warmed NEAREST-FIRST, outward from the version on screen, and re-run on
  // every rail tap so the order follows the user. Warming in plain version
  // order meant the next version you were actually going to tap sat behind
  // every version before it: land on version 7 of 8 and its own decode
  // queued behind seven you were not looking at. Distance from the active
  // index is the best available guess at what gets tapped next, in both
  // directions — stepping back down the rail is most of what comparing is.
  const versionPaths = project?.versions.map(stageRelativePath).join('|') ?? '';
  const activeIndex = project?.activeVersionIndex ?? 0;
  useEffect(() => {
    if (!project) return;
    const byDistance = project.versions
      .map((v, i) => ({ uri: resolveProjectPath(project.id, stageRelativePath(v)), distance: Math.abs(i - activeIndex) }))
      .sort((a, b) => a.distance - b.distance)
      .map((v) => v.uri);
    warmImages(byDistance);
    // `versionPaths` and `activeIndex` are the dependencies that actually
    // change; `project` is a new object on every store update and would
    // re-run this constantly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versionPaths, activeIndex]);

  if (!project) return <View style={styles.loading} />;

  // Design/design_handoff_template_upload_flow 1q: a version a template made
  // gets the template row instead of the prompt quote, Refine opens the
  // GUIDED editor, and — while this session still holds the request that
  // made it — Try again re-runs those exact inputs.
  const activeTemplate = activeVersion(project).template;
  const lastResult = useTemplateSessionStore.getState().lastResult;
  const retryRequest =
    activeTemplate && lastResult?.versionId === activeVersion(project).id ? lastResult.request : null;
  const profileRun = sessionPurpose === 'profile' && activeTemplate?.styleId === sessionStyleId;

  // To the cropper, opening on the portrait rule's framing (the face sits
  // high in a 3:4 result); the person adjusts it from there. The stage
  // tier: plenty for a 512px avatar, and already on disk.
  const setAsProfilePhoto = () =>
    navigation.navigate('AvatarCrop', {
      uri: resolveProjectPath(project.id, stageRelativePath(activeVersion(project))),
      bias: 'portrait',
      returnTo: 'profile',
    });

  const reportActiveResult = () => {
    const version = activeVersion(project);
    if (version.kind !== 'ai_edit' || !version.remoteId) {
      showToast('This result is not ready to report yet.', 'error');
      return;
    }
    Alert.alert(
      'Report this result?',
      'Choose the reason that best describes the issue. PhotoPilot receives the report without opening another app.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Offensive',
          style: 'destructive',
          onPress: () => reportGeneratedContent(version.remoteId!, 'offensive')
            .then(() => showToast('Thanks. Your report was sent.'))
            .catch(() => showToast('We could not send that report. Try again later.', 'error')),
        },
        {
          text: 'Other',
          onPress: () => reportGeneratedContent(version.remoteId!, 'other')
            .then(() => showToast('Thanks. Your report was sent.'))
            .catch(() => showToast('We could not send that report. Try again later.', 'error')),
        },
      ],
    );
  };

  const crop = project.geometry.crop;
  const croppedWidth = crop ? crop.width * project.source.width : project.source.width;
  const croppedHeight = crop ? crop.height * project.source.height : project.source.height;
  const isRotated = project.geometry.rotate === 90 || project.geometry.rotate === 270;
  const stageSourceWidth = isRotated ? croppedHeight : croppedWidth;
  const stageSourceHeight = isRotated ? croppedWidth : croppedHeight;

  const maxBoxWidth = Math.max(stageSize.width - stage.padH * 2, 0);
  const maxBoxHeight = Math.max(stageSize.height - stage.padV * 2, 0);
  // Two boxes, same as the editor stage: `baseBox` is the photo UNROTATED
  // and is what BeforeAfterSlider lays its card out at, `box` is what that
  // card presents on screen at this rotation. The slider turns the card with
  // a transform and draws its own rounded corners and shadow, so there is no
  // box/clip wrapper around it here any more — one would clip the turned
  // card back to the unrotated rectangle.
  const baseBox = computeStageBox(croppedWidth, croppedHeight, maxBoxWidth, maxBoxHeight);
  const box = computeStageBox(stageSourceWidth, stageSourceHeight, maxBoxWidth, maxBoxHeight);

  return (
    <View style={styles.container}>

      {/* The chrome clearance is a MARGIN, not padding: `onLayout` reports a
          view's border box, so padding here would still be inside the height
          the photo is then sized against and the picture would keep running
          up under the status bar. A margin shrinks the measured box itself,
          so `maxBoxHeight` and the centring below both get it for free. */}
      <View
        style={[styles.stageArea, { marginTop: insets.top + TOP_INSET }]}
        onLayout={(e) => setStageSize({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      >
        <View style={styles.stageCenter}>
          <View style={{ width: baseBox.width, height: baseBox.height }}>
              {/* No `key` on this. Keying it by the active version id forced
                  a full unmount and remount on every tap of the version rail
                  — a new Skia Canvas plus a fresh decode of BOTH images —
                  and the photo went black for the 50-150ms that took. The
                  component handles a changed `afterUri` perfectly well as a
                  prop; it was the remount that was expensive. Dropping the
                  key also means a divider you have dragged stays where you
                  put it while you step through versions, which is the point
                  of dragging it. */}
              <BeforeAfterSlider
                width={baseBox.width}
                height={baseBox.height}
                displayWidth={box.width}
                displayHeight={box.height}
                beforeUri={beforeUri ?? ''}
                afterUri={afterUri ?? ''}
                // Decoded here and handed over, so switching versions swaps
                // one already-decoded image rather than blanking the canvas.
                // `before` is the original and never changes; only `after`
                // moves with the rail.
                beforeImage={beforeImage}
                afterImage={afterImage}
                afterColorMatrix={adjustColorMatrix}
                beforeLabel={project.activeVersionIndex > 1 ? 'ORIGINAL' : 'BEFORE'}
                afterLabel="AFTER"
                rotate={project.geometry.rotate}
                flipH={project.geometry.flipH}
                flipV={project.geometry.flipV}
                crop={crop}
                dividerEnabled={compareOn}
                // Fully-after: this screen exists to show what was made.
                initialCompare={0}
              />
          </View>
        </View>

        <VersionRail
          project={project}
          onSelectVersion={(i) => goToVersion(i)}
          onOpenHistory={() => setActiveSheet('history')}
        />
      </View>

      <View style={[styles.header, { top: insets.top }]} pointerEvents="box-none">
        <GlassButton
          blurKey="headerCircle"
          tint={colors.tray}
          size={44}
          accessibilityLabel="Go back"
          onPress={() => navigation.goBack()}
        >
          <ChevronBackIcon size={17} />
        </GlassButton>
        <AppText variant="versionMeta" color={colors.bone}>
          {versionLabel(project, project.activeVersionIndex)}
        </AppText>
        <View style={styles.headerRight}>
          <GlassButton
            blurKey="headerCircle"
            tint={colors.tray}
            size={44}
            accessibilityLabel="Compare with the original"
            accessibilityHint="Shows a draggable divider between the original photo and this version"
            // The ONLY visual cue for on/off is the glyph turning ember —
            // same as the editor's own compare button.
            accessibilityState={{ selected: compareOn }}
            onPress={() => setCompareOn((on) => !on)}
          >
            <CompareIcon size={19} color={compareOn ? colors.ember : undefined} />
          </GlassButton>
          <GlassButton
            blurKey="headerCircle"
            tint={colors.tray}
            size={44}
            accessibilityLabel="More options"
            accessibilityHint="Edit history and start over"
            onPress={() => setActiveSheet('menu')}
          >
            <KebabIcon size={19} />
          </GlassButton>
        </View>
      </View>

      <View style={[styles.bottomContent, { paddingBottom: 16 + insets.bottom }]}>
        {activeTemplate ? (
          <TemplateRow
            template={activeTemplate}
            onUseAnotherPhoto={() => {
              // Restarts the same template on the upload screen, fresh.
              useTemplateSessionStore.getState().setPhoto(null);
              navigation.popTo('TemplateUpload', {
                styleId: activeTemplate.styleId,
                ...(profileRun ? { purpose: 'profile' as const } : {}),
              });
            }}
          />
        ) : (
          <AppText variant="caption" color={colors.boneSecondary} numberOfLines={2}>
            {project.activeVersionIndex === 0
              ? 'Original photo — describe an edit to begin.'
              : `"${activeVersion(project).label}"`}
          </AppText>
        )}

        <View style={styles.actionsRow}>
          {profileRun ? (
            <PrimaryButton
              label="Set as profile photo"
              accessibilityHint="Opens the framing step, then makes this result your profile photo"
              onPress={setAsProfilePhoto}
              style={styles.flexItem}
            />
          ) : (
          <PrimaryButton
            label={saving ? 'Saving…' : requiresSaveAd ? 'Watch ad to save' : 'Save'}
            // Still contains the visible word (WCAG 2.5.3 Label in Name), so
            // "tap Save" keeps working for voice control in both states.
            accessibilityLabel={saving ? 'Saving photo' : requiresSaveAd ? 'Watch ad to save photo' : 'Save photo'}
            accessibilityHint="Saves this version to your photo library"
            disabled={saving}
            onPress={() => save(project)}
            style={styles.flexItem}
          />
          )}
          <GlassButton
            blurKey="headerCircle"
            tint={colors.tray}
            radius={radii.button}
            accessibilityLabel="Refine this edit"
            accessibilityHint="Describe another change to make to this version"
            style={styles.flexItem}
            contentStyle={styles.refineBtn}
            // Opens the EDITOR on this version rather than a text-only sheet.
            // Refining is "keep working on what I just got", and the editor
            // is the only place that offers all of it — the prompt field and
            // its chips, the Area brush, and the adjust sliders — against
            // the created image as the base. The sheet could only take a
            // sentence and could never carry a mask (it passed `mask: null`
            // unconditionally), so choosing it meant silently giving up two
            // of the three tools. This also makes the separate "Edit" link
            // that used to sit in the row below redundant, which is why it
            // is gone.
            // PUSH, not navigate: after Editor -> Generate -> Result the stack
            // already holds an Editor under this screen, and `navigate` goes
            // BACK to an existing screen of the same name — it popped Result
            // and landed on the old editor, whose Back then went Home. A new
            // editor on top opens on this result as its input and comes back
            // here.
            onPress={() =>
              navigation.push(
                'Editor',
                activeTemplate
                  ? { projectId: project.id, templateStyleId: activeTemplate.styleId }
                  : { projectId: project.id }
              )
            }
          >
            <SparkleIcon size={17} color={colors.emberInk} />
            <AppText variant="cta" color={colors.bone}>
              Refine
            </AppText>
          </GlassButton>
        </View>

        <View style={styles.linksRow}>
          {retryRequest ? (
            <TextButton
              label="Try again"
              accessibilityHint="Runs the same template on the same photos again for a new result"
              onPress={() => navigation.push('Processing', retryRequest)}
              color={colors.boneSecondary}
            />
          ) : (
          <TextButton
            label="Undo"
            accessibilityLabel="Undo last change"
            accessibilityHint="Goes back to the previous version"
            // Nothing to undo at the original: the press is already a
            // no-op here, so the state says so rather than the button
            // silently doing nothing.
            accessibilityState={{ disabled: project.activeVersionIndex === 0 }}
            onPress={() => {
              if (project.activeVersionIndex > 0) goToVersion(project.activeVersionIndex - 1);
            }}
            color={colors.boneSecondary}
          />
          )}
          <TextButton
            label={sharing ? 'Sharing…' : 'Share'}
            accessibilityLabel="Share photo"
            accessibilityHint="Sends this version to another app"
            accessibilityState={{ busy: sharing, disabled: sharing }}
            onPress={() => share(project)}
            color={colors.boneSecondary}
          />
          <TextButton
            label="History"
            accessibilityLabel="Edit history"
            accessibilityHint="Opens the list of every version of this photo"
            onPress={() => setActiveSheet('history')}
            color={colors.boneSecondary}
          />
        </View>
      </View>

      <Scrim
        visible={activeSheet !== null}
        accessibilityLabel={activeSheet ? `Close ${SHEET_TITLE[activeSheet]}` : 'Close'}
        onPress={() => setActiveSheet(null)}
      />
      <BottomSheet
        open={activeSheet !== null}
        height={activeSheet === 'history' ? 340 : 260}
        accessibilityLabel={activeSheet ? SHEET_TITLE[activeSheet] : undefined}
        onDismiss={() => setActiveSheet(null)}
      >
        {activeSheet === 'history' && (
          <HistorySheet
            rows={historyRows}
            onGoBack={(index) => {
              goToVersion(index);
              setActiveSheet(null);
            }}
            onDelete={handleDeleteVersion}
          />
        )}
        {activeSheet === 'menu' && (
          <MenuSheet
            editCount={editCount(project)}
            onEditHistory={() => setActiveSheet('history')}
            // Pushed for the same reason as Refine above.
            onBasicAdjustments={() => navigation.push('Editor', { projectId: project.id })}
            onReportGeneratedContent={project.activeVersionIndex > 0 ? reportActiveResult : undefined}
            onStartOver={() => {
              resetAdjustments();
              goToVersion(0);
              setActiveSheet(null);
              navigation.popToTop();
              navigation.navigate('Editor', { projectId: project.id });
            }}
          />
        )}
      </BottomSheet>
    </View>
  );
}

function TemplateRow({ template, onUseAnotherPhoto }: { template: VersionTemplate; onUseAnotherPhoto: () => void }) {
  const referenceUri = useStyleCatalogStore((s) => s.styleById(template.styleId)?.heroUri ?? null);
  return (
    <View style={styles.templateRow}>
      <View style={styles.templateThumb}>
        {referenceUri ? (
          <Image source={{ uri: referenceUri }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : null}
      </View>
      <View style={styles.templateCopy}>
        <AppText variant="secondary" color={colors.bone} numberOfLines={1}>
          {template.name}
        </AppText>
        <AppText variant="versionMeta" color={colors.boneSecondary}>
          {`TEMPLATE · ${template.imageCount} ${template.imageCount === 1 ? 'IMAGE' : 'IMAGES'}`}
        </AppText>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Use another photo"
        accessibilityHint={`Starts ${template.name} again with a different photo`}
        onPress={onUseAnotherPhoto}
        style={({ pressed }) => [styles.anotherPill, pressed && styles.pressed]}
      >
        <AppText variant="link" color={bone(0.85)}>
          Use another photo
        </AppText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  templateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  templateThumb: {
    width: 30,
    height: 30,
    borderRadius: radii.sm,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
    borderWidth: 1,
    borderColor: colors.thumbBorder,
  },
  templateCopy: { flex: 1, gap: 2 },
  anotherPill: {
    height: 34,
    paddingHorizontal: 13,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    backgroundColor: white(0.04),
    justifyContent: 'center',
  },
  pressed: { opacity: 0.6 },
  container: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  loading: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  header: {
    // Rendered AFTER the stage in the tree, not before it. Absolute
    // positioning takes it out of flow but not out of paint order, and the
    // photo is a full-bleed sibling — with the header first, the back button
    // and the kebab were painted over by the photo and were neither visible
    // nor tappable. EditorScreen has always ordered these the same way; this
    // screen only got away with it while the photo was small enough to leave
    // a gap at the top.
    position: 'absolute',
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  stageArea: {
    // `marginTop` is applied inline — safe-area top plus the same TOP_INSET
    // (44pt header bar + 6pt) the editor's stage reserves, so the photo
    // clears the status bar and the floating header on both screens by the
    // same rule rather than by two different guesses.
    flex: 1,
  },
  stageCenter: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: stage.padH,
    paddingVertical: stage.padV,
  },
  bottomContent: {
    paddingHorizontal: 18,
    paddingTop: 16,
    gap: 12,
  },
  flexItem: {
    flex: 1,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  refineBtn: {
    // No `flex: 1` here — that is the wrapper's job (styles.flexItem) and
    // belongs in `style`; this is the glass surface's own box.
    height: touch.primaryButton.editor, // 54 — matches Save beside it
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  linksRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 28,
  },
});
