// mobile/src/screens/EditorScreen.tsx
//
// Step 26. Three bands: a floating header (back circle, centre credit pill
// — static in M1, kebab), the photo stage, and a fixed prompt tray. Not a
// port of the inherited src/screens/EditorScreen.tsx — that file is 18
// eager panel imports, a 17-case switch, a module singleton driving a
// manual forceUpdate, a 37-line web-keyboard block, and a bottom toolbar
// PhotoPilot does not have. Its one salvageable fragment, `delayLongPress`,
// isn't used here directly since MaskCanvas/BeforeAfterSlider's own gesture
// configs already encode the design's peek threshold independently.
//
// Replacing this file is also where most of the deferred quarantine
// deletions this session noted finally happen: this screen was the ONLY
// thing that imported MaskPanel.tsx, HistoryTimeline.tsx, BottomToolbar.tsx
// and ToolButton.tsx, all deleted alongside it — none are reachable from
// anywhere else. src/core/historyManager.ts is the one exception: unlike
// this session's earlier assumption, it wasn't only serving the old
// EditorScreen.tsx — src/core/store.ts (quarantined, still compiling for
// the 17 feature panels PhotoPilot hasn't touched) imports it directly, so
// it stays. See sheets/HistorySheet.tsx's own note.
//
// The six action-row chips replace the prompt text rather than appending —
// copied verbatim from the design handoff's own script (CHIPS), not
// re-derived, since two of the six chips need an exact trailing space for
// the caret to land mid-sentence. (The tray used to also carry a title line
// with four states (masking / hasMask / vIdx>0 / else) — removed by the
// later design_handoff_brush_mask_edit_flow pass below, which has no title
// line at all.)
//
// Full generate -> mock provider -> Processing/Result wiring is Step 29, a
// separate step; Generate here does the LOCAL part (validates the prompt,
// focuses the field if empty) and pushes Processing, matching this step's
// own scope (depends on 18, 19, 22, 24, 25 — not 14, 27, 28).
//
// design_handoff_brush_mask_edit_flow (later pass): the header above — back
// circle, credits pill, compare, kebab — is UNCHANGED; product asked to keep
// it verbatim. Everything below it is not: BrushRow's inline chip<->brush
// cross-fade is gone (masking is a full-screen mode now, cross-fading in on
// top of this screen rather than swapping inline — see BrushMaskScreen.tsx
// and `openMask`/`closeMask` below), the composer's title row is gone (the new design has
// none — History is already reachable from the kebab menu, so that link was
// pure duplication), and the tray footer's separate Adjust button + full
// width "Generate" PrimaryButton are folded into one field row (a settings
// button beside PromptInput's own new trailing send button). The one thing
// added back in, NOT in the new design's own mockup: a transient "Done"
// text button, visible only while the field is focused. There is no
// tap-outside-to-dismiss surface here (PhotoStage's own gestures rule that
// out, same reasoning as this file's very first version) and a multiline
// field's return key can't double as a dismiss either — without this,
// there is no way to close the keyboard without submitting.
//
// Design/design_handoff_template_upload_flow 1e-1o. The prompt box is
// features/template-editor/TemplateComposer.tsx on EVERY editor — attachment
// stack and + picker, Higher quality, the full-width field with the credit
// cost on Send, @Photo mentions — driven by domain/templateEditor.ts's
// reducer. Opened with `templateStyleId` (Template upload's "Edit in
// editor", or Refine on a template result), it is TEMPLATE MODE, which adds
// one restriction and its trimmings: the prompt starts as the template's
// guided sentence, editable only in its blanks until "Edit as text"
// normalises it, with idea chips over the photo, a drop zone once Photo 1 is
// removed (a replacement becomes a new project) and the template request on
// Send. Without it the composer starts in full-text mode on FREE_EDIT_SPEC,
// and Photo 1 is locked.
//
// Select area floats just above the tray and the local adjustments sit in it
// above the field (features/editor-tools/EditTools.tsx) — not on the photo,
// where they were hard to see on busy images. Both give way while the prompt
// is focused.
import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { colors, curve, duration, radii } from '../design';
import { AppText } from '../design/components/AppText';
import { BottomSheet } from '../design/components/BottomSheet';
import { GlassButton } from '../design/components/GlassButton';
import { Scrim } from '../design/components/Scrim';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { CompareIcon } from '../design/icons/compare';
import { DiamondIcon } from '../design/icons/diamond';
import { KebabIcon } from '../design/icons/kebab';
import { useAdjustColorMatrix } from '../imaging/adjustFilter';
import { BrushMaskScreen } from '../imaging/BrushMaskScreen';
import { CropScreen } from '../imaging/CropScreen';
import { PhotoStage } from '../imaging/PhotoStage';
import { useStageLayout } from '../imaging/useStageLayout';
import { activeVersion, editCount, hasEdits as projectHasEdits, originalVersion, stageRelativePath } from '../domain/selectors';
import type { Adjustments, MaskSpec, MaskStroke } from '../domain/types';
import { computeDisplayToSourceTransform } from '../imaging/maskGeometry';
import { computeStageBox } from '../imaging/stageGeometry';
import { gcPrunedVersionFiles, readProjectDocument, resolveProjectPath } from '../persistence/projectFiles';
import { deleteRemoteVersion } from '../ai/projectDeletion';
import { AdjustSheet } from '../sheets/AdjustSheet';
import type { AdjustTool, FlipAxis, RotateDirection } from '../sheets/AdjustSheet';
import { EditTools, SelectAreaButton } from '../features/editor-tools/EditTools';
import type { EditTool } from '../features/editor-tools/EditTools';
import { HistorySheet } from '../sheets/HistorySheet';
import type { HistoryRowData } from '../sheets/HistorySheet';
import { MenuSheet } from '../sheets/MenuSheet';
import { useSavePhoto } from '../imaging/useSavePhoto';
import { adsConfigured } from '../commerce/ads';
import { SHEET_TITLE } from '../sheets/types';
import type { SheetKind } from '../sheets/types';
import { useEntitlementStore } from '../state/entitlementStore';
import { EDIT_CREDIT_COST } from '../commerce/pricing';
import { useProjectStore } from '../state/projectStore';
import { pickImageFromCamera, pickImageFromLibrary } from '../platform/pickImage';
import type { PickedImage } from '../platform/pickImage';
import { templateFor } from '../domain/styleCatalog';
import {
  FREE_EDIT_SPEC,
  PHOTO_SLOT,
  REFERENCE_SLOT,
  displayLabel,
  promptExcerpt,
  resolveTemplateSend,
  serializePrompt,
  slotForRole,
} from '../domain/templates';
import type { ImageRole } from '../domain/templates';
import {
  canSend,
  currentIdea,
  initialFreeEditorState,
  initialTemplateEditorState,
  missingSlots,
  pickCopy,
  promptText,
  sendSlots,
  slotLabel,
  stackSlots,
  templateEditorReducer,
} from '../domain/templateEditor';
import type { SlotState, TemplateEditorAction, TemplateEditorState } from '../domain/templateEditor';
import { TemplatePreview } from '../features/template-editor/TemplatePreview';
import { IdeaChips } from '../features/template-editor/IdeaChips';
import { ImagePickSheet } from '../features/template-editor/ImagePickSheet';
import type { PickSheetContent } from '../features/template-editor/ImagePickSheet';
import { PhotoDropZone } from '../features/template-editor/PhotoDropZone';
import { TemplateComposer } from '../features/template-editor/TemplateComposer';
import type { TemplateComposerHandle } from '../features/template-editor/TemplateComposer';
import { ensureTemplateProject, qualityForCost } from '../features/template-editor/templateProject';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { templateSessionBlanks, useTemplateSessionStore } from '../state/templateSessionStore';
import type { TemplatePhoto } from '../state/templateSessionStore';
import type { RootStackParamList } from '../app/routes';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EditorTour } from '../features/editor-tour/EditorTour';
import { hasSeenEditorTour, markEditorTourSeen } from '../features/editor-tour/tourStorage';

/** How long compare mode stays on after the photo goes back to matching the
 *  original. Long enough to sit out a slider scrubbing through zero (see
 *  canCompare below), short enough that a deliberate Reset still reads as
 *  immediate. */
const COMPARE_RELEASE_MS = 600;

type Props = NativeStackScreenProps<RootStackParamList, 'Editor'>;

/** Slot 1's attachment in template mode: the project's own photo, which is
 *  what gets edited and sent — its thumbnail is read from the project at
 *  render time rather than stored here. */
const PROJECT_PHOTO = 'project://active';

export function EditorScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const project = useProjectStore((s) => s.current);
  const createProject = useProjectStore((s) => s.createProject);
  const setAdjustment = useProjectStore((s) => s.setAdjustment);
  const resetAdjustments = useProjectStore((s) => s.resetAdjustments);
  // The kebab's Save row. This screen is where an adjust-only edit lives and
  // dies: the ember Save button is on Result, and Result is only ever
  // reached by generating, so without this there is no way to get a cropped,
  // straightened, warmed-up photograph out of the app without spending a
  // credit on an AI edit nobody asked for. `setAdjustment` writes every
  // slider move straight into the store (see handleAdjust below), so the
  // project this saves is always the photo currently on the stage.
  const { saving, save } = useSavePhoto();
  const setGeometry = useProjectStore((s) => s.setGeometry);
  const goToVersion = useProjectStore((s) => s.goToVersion);
  const deleteVersion = useProjectStore((s) => s.deleteVersion);
  const creditsLabel = useEntitlementStore((s) => s.creditsLabel());
  const subscribed = useEntitlementStore((s) => s.subscribed);
  // With the diamond in the header, "0 CREDITS LEFT" crowds a 360dp phone;
  // under 390 the pill drops "left", as on Home (the a11y label keeps it).
  const { width: windowWidth } = useWindowDimensions();
  const pillLabel = windowWidth < 390 ? creditsLabel.replace(/ left$/, '') : creditsLabel;

  const [activeSheet, setActiveSheet] = useState<SheetKind | null>(null);
  // `masking` is mount AND animation state together, by construction:
  // `openMask` sets it true and starts the fade-IN in the same call;
  // `closeMask` starts the fade-OUT first and only sets it false once that
  // has actually finished (see `finishClosingMask`). The two are never out
  // of step, so one boolean covers both "is BrushMaskScreen in the tree"
  // and "should the rest of the screen behave as if masking" (canCompare,
  // the compareOn reset below) without a second flag to keep in sync.
  //
  // design_handoff_brush_mask_edit_flow's own README: "Tap ⬚ → push mask
  // mode (cross-fade + 150ms scrim fade in)". The overlay mounts on TOP of
  // the ordinary header/stage/tray (which stay mounted underneath,
  // unchanged) rather than replacing them outright, specifically so this
  // can be a real cross-fade instead of a hard cut — duration.fade is this
  // app's own existing token for exactly this class of transition ("opacity
  // swap, scrim, border/bg").
  const [masking, setMasking] = useState(false);
  const maskOverlayOpacity = useSharedValue(0);
  // Feeds `dividerEnabled` below — the stage's PERSISTENT draggable divider
  // only ever appears while this is true, and only pressing the header's
  // compare icon sets it (long-press-to-peek is separate and always works,
  // see PhotoStage.tsx/BeforeAfterSlider.tsx). Reset the instant comparing
  // stops being possible (masking starts, or the project has nothing left
  // to compare against after Start Over) so a later edit never makes the
  // divider reappear on its own; it always takes a fresh press.
  const [compareOn, setCompareOn] = useState(false);
  // Persisted mask, and its redo stack — BOTH survive brush mode closing and
  // reopening (design_handoff_brush_mask_edit_flow's own README: "keep the
  // stack while the mask exists so re-entering the mode can still undo").
  // BrushMaskScreen.tsx works on its own local draft copy of these and only
  // ever hands a final copy back via onDone; Cancel never touches either one.
  const [maskStrokes, setMaskStrokes] = useState<MaskStroke[]>([]);
  const [maskRedoStack, setMaskRedoStack] = useState<MaskStroke[]>([]);

  // ---- Template mode (see this file's header) ----
  const templateStyleId = route.params.templateStyleId;
  const templateStyle = useStyleCatalogStore((s) => (templateStyleId ? s.styleById(templateStyleId) : undefined));
  const spec = useMemo(() => (templateStyle ? templateFor(templateStyle) : null), [templateStyle]);
  const isTemplate = spec !== null;
  // A scene template edits the reference, not Photo 1, so a brush painted on
  // Photo 1 would mark the wrong picture — the server refuses the pair, and
  // full-prompt mode does not offer Select area for one.
  const sceneTemplate = spec?.referenceRole === 'scene';
  // The prompt box is the SAME composer with or without a template (product
  // decision, after the template handoff): attachment stack, Higher
  // quality, full-width field with the credit cost on Send, @Photo mentions.
  // A template adds exactly one thing — its guided sentence, locked until
  // "Edit as text" normalises it. Without one the composer runs on
  // FREE_EDIT_SPEC and starts in full-text mode.
  const composerSpec = spec ?? FREE_EDIT_SPEC;
  const [tpl, tplDispatch] = useReducer(
    (state: TemplateEditorState, action: TemplateEditorAction) => templateEditorReducer(composerSpec, state, action),
    undefined,
    () =>
      spec
        ? {
            ...initialTemplateEditorState(
              { uri: PROJECT_PHOTO },
              // A `referenceIsPhoto` template's reference is already Photo 1.
              templateStyle?.heroUri && !spec.referenceIsPhoto ? { uri: templateStyle.heroUri } : null
            ),
            // Whatever was typed on Template upload's text fields.
            blanks: templateSessionBlanks(templateStyleId),
          }
        : initialFreeEditorState({ uri: PROJECT_PHOTO })
  );
  // … and back the other way, so Template upload shows what was typed here.
  useEffect(() => {
    if (!isTemplate) return;
    const session = useTemplateSessionStore.getState();
    if (session.styleId === templateStyleId) session.setBlanks(tpl.blanks);
  }, [isTemplate, templateStyleId, tpl.blanks]);
  const [templateFocused, setTemplateFocused] = useState(false);
  const [trayHeight, setTrayHeight] = useState<number | undefined>(undefined);
  // The first-run tour (features/editor-tour): only the plain editor has both
  // controls it explains, and it waits for the tray to be measured, because
  // it is positioned from the tray's height.
  const [tourPending, setTourPending] = useState(false);
  const trayMeasured = trayHeight !== undefined;
  useEffect(() => {
    if (isTemplate || !trayMeasured) return;
    let alive = true;
    hasSeenEditorTour().then((seen) => {
      if (alive && !seen) setTourPending(true);
    });
    return () => {
      alive = false;
    };
  }, [isTemplate, trayMeasured]);
  const finishTour = useCallback(() => {
    setTourPending(false);
    markEditorTourSeen();
  }, []);
  const composerRef = useRef<TemplateComposerHandle>(null);
  // Set once a template Send has gone out, so the discard prompt below does
  // not stand in the way of leaving after the edit was actually used.
  const templateSentRef = useRef(false);
  const templateError = useTemplateSessionStore((s) =>
    s.generationError?.origin === 'editor' ? s.generationError.message : null
  );

  // The template's quoted cost is what the server charges at that cost's
  // quality (templateProject.ts), so the toggle starts where the quote is.
  const [highQuality, setHighQuality] = useState(() =>
    templateStyle ? qualityForCost(templateStyle.creditCost) === 'high' : false
  );
  // Crop mode: the same mount-and-animation-in-one-boolean arrangement as
  // `masking` above, layered the same way, for the same reason — the photo
  // you are about to crop is already on screen, so the transition onto it
  // should be a cross-fade and not a cut. There is deliberately no
  // `cropPreset` state beside it any more: since imaging/CropScreen.tsx the
  // stored rect can be any rectangle, and which named ratio produced it is
  // re-derived from the rect itself when crop reopens.
  const [cropping, setCropping] = useState(false);
  // Which tool the Adjust sheet opens on: the one tapped in the tray's tool
  // row, or Brightness from the kebab's Basic adjustments.
  const [adjustTool, setAdjustTool] = useState<AdjustTool>('brightness');
  // Bumped per open, so a reopen during the close animation (while the old
  // content is still mounted — see sheetContent) still lands on its tool.
  const [adjustOpenCount, setAdjustOpenCount] = useState(0);
  const cropOverlayOpacity = useSharedValue(0);

  // Load the project if it isn't already the one open (e.g. deep-linked, or
  // returning from a version change made on the Result screen).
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

  // One stable object, because it is now a PROP (AdjustSheet's
  // `adjustValues`) and not just an argument to useAdjustColorMatrix. A
  // fresh literal per render would give the sheet a new object every time
  // and defeat the point of not re-rendering during a drag.
  const adjustValues = useMemo(
    () => ({ brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness }),
    [brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness]
  );

  // Seeds the shared values from the loaded project — and ONLY from a load.
  //
  // This used to depend on `project`, which zustand replaces wholesale on
  // every write. A slider drag wrote the store per touch sample, so this
  // effect re-ran per sample and wrote all nine values back over the one the
  // gesture had just set: the photo was chasing a value React had already
  // overwritten. Dragging no longer touches the store at all (see
  // handleAdjustmentChange), but keying this to the project's identity is
  // what makes that safe rather than accidental — nothing else changes
  // `adjustments` behind the UI's back, and the two paths that do change
  // them deliberately (handleReset, and the slider itself) write the shared
  // values themselves.
  const projectId = project?.id;
  useEffect(() => {
    const loaded = useProjectStore.getState().current;
    if (!loaded) return;
    brightness.value = loaded.adjustments.brightness;
    contrast.value = loaded.adjustments.contrast;
    highlights.value = loaded.adjustments.highlights ?? 0;
    shadows.value = loaded.adjustments.shadows ?? 0;
    saturation.value = loaded.adjustments.saturation;
    vibrance.value = loaded.adjustments.vibrance ?? 0;
    warmth.value = loaded.adjustments.warmth;
    tint.value = loaded.adjustments.tint ?? 0;
    sharpness.value = loaded.adjustments.sharpness;
  }, [projectId, brightness, contrast, highlights, shadows, saturation, vibrance, warmth, tint, sharpness]);

  useEffect(() => {
    if (!project || masking || !projectHasEdits(project)) {
      setCompareOn(false);
    }
  }, [project, masking]);

  // Opens the overlay AND starts its fade-in in the same call — see
  // `masking`'s own comment above for why one boolean can drive both.
  const openMask = useCallback(() => {
    setMasking(true);
    maskOverlayOpacity.value = withTiming(1, { duration: duration.fade, easing: curve.emphasized });
  }, [maskOverlayOpacity]);

  // The actual unmount, deferred until the fade-out below reports finished
  // (never called directly — see `closeMask`). design's own "Returning from
  // mask mode re-opens the keyboard immediately (field keeps focus)" — for
  // BOTH Done and Cancel, since either way you're back in the ordinary
  // composer and typing is the next likely action. PromptInput never
  // unmounts across this transition (only BrushMaskScreen, layered on top
  // of it, does), so this can call `.focus()` directly rather than waiting
  // on an effect to see a remount that no longer happens.
  const finishClosingMask = useCallback(() => {
    setMasking(false);
    composerRef.current?.focus();
  }, []);

  // Cancel and Done both end here (see BrushMaskScreen's own onDone/
  // onCancel below) — whatever they needed to persist (or not) into
  // maskStrokes/maskRedoStack has already happened by the time this runs;
  // this only owns the exit ANIMATION.
  const closeMask = useCallback(() => {
    maskOverlayOpacity.value = withTiming(
      0,
      { duration: duration.fade, easing: curve.emphasized },
      (finished) => {
        if (finished) runOnJS(finishClosingMask)();
      }
    );
  }, [maskOverlayOpacity, finishClosingMask]);

  const maskOverlayStyle = useAnimatedStyle(() => ({
    opacity: maskOverlayOpacity.value,
  }));

  const openCrop = useCallback(() => {
    setCropping(true);
    cropOverlayOpacity.value = withTiming(1, { duration: duration.fade, easing: curve.emphasized });
  }, [cropOverlayOpacity]);

  const finishClosingCrop = useCallback(() => setCropping(false), []);

  // Both Cancel and Done land here, and by the time they do the rect has
  // already been committed (or not). This owns the exit animation only —
  // same split as closeMask.
  const closeCrop = useCallback(() => {
    cropOverlayOpacity.value = withTiming(
      0,
      { duration: duration.fade, easing: curve.emphasized },
      (finished) => {
        if (finished) runOnJS(finishClosingCrop)();
      }
    );
  }, [cropOverlayOpacity, finishClosingCrop]);

  const cropOverlayStyle = useAnimatedStyle(() => ({ opacity: cropOverlayOpacity.value }));

  // What the sheet is SHOWING, which outlives `activeSheet` by the close
  // animation: clearing the content the instant `open` went false slid an
  // empty panel down over the tray. Set during render (not in an effect) so
  // a newly opened sheet has its content on its very first frame.
  const [sheetContent, setSheetContent] = useState<SheetKind | null>(activeSheet);
  if (activeSheet !== null && sheetContent !== activeSheet) setSheetContent(activeSheet);
  useEffect(() => {
    if (activeSheet !== null) return;
    const timer = setTimeout(() => setSheetContent(null), duration.sheet);
    return () => clearTimeout(timer);
  }, [activeSheet]);

  // Mounting the Adjust sheet's content costs the main thread a few frames
  // (its value readout is a TextInput, slow to create on iOS). Started in
  // the same commit, those frames were dropped from the open animation: the
  // tray, the photo and the first third of the sheet's slide all arrived at
  // once. So the content mounts first, off-screen under the closed sheet,
  // and the sheet opens two frames later. Straight from another sheet (the
  // menu's Basic adjustments) the swap is in place and needs no head start.
  const openAdjust = useCallback(
    (tool: AdjustTool) => {
      setAdjustTool(tool);
      setAdjustOpenCount((n) => n + 1);
      if (activeSheet !== null) {
        setActiveSheet('adjust');
        return;
      }
      setSheetContent('adjust');
      requestAnimationFrame(() => requestAnimationFrame(() => setActiveSheet('adjust')));
    },
    [activeSheet]
  );

  const handleTool = useCallback(
    (tool: EditTool) => (tool === 'crop' ? openCrop() : openAdjust(tool)),
    [openCrop, openAdjust]
  );

  // The COMMIT, called once when a drag ends — not once per touch sample.
  // The live preview is the slider writing `adjustValues[key]` straight from
  // its gesture worklet, which the photo's colour matrix already derives
  // from on the UI thread; this is only the part React and the persisted
  // document need to know about. Writing the shared value here too keeps
  // the function correct for callers that are not the slider (the
  // double-tap-to-zero readout, a screen reader's increment), where the
  // gesture path never ran.
  const handleAdjustmentChange = useCallback((key: keyof Adjustments, value: number) => {
    adjustValues[key].value = value;
    setAdjustment(key, value);
  }, [setAdjustment, adjustValues]);

  // resetAdjustments() clears project.geometry too (crop included), so there
  // is nothing left here for the crop to reset — the ratio strip re-derives
  // itself from the rect the next time crop opens, and with no rect it
  // derives Original.
  const handleReset = useCallback(() => {
    for (const v of Object.values(adjustValues)) v.value = 0;
    resetAdjustments();
  }, [resetAdjustments, adjustValues]);

  const adjustColorMatrix = useAdjustColorMatrix(adjustValues);

  const stageSheet = activeSheet === 'adjust' || activeSheet === 'advanced' ? activeSheet : null;

  // Under an Adjust sheet the tray fades out and stops taking touches, but
  // stays in layout — a deliberate exception to BottomSheet.tsx's
  // display:none convention. Cutting it from layout on the first frame left
  // the sheet rising through an empty black band where the tray had been,
  // and display:none on Fabric unmounts the tray's native views, so every
  // close rebuilt them mid-animation. Transparent, it cannot bleed through
  // the sheet either, which is what that convention was protecting against.
  const trayOpacity = useDerivedValue(() =>
    withTiming(stageSheet ? 0 : 1, { duration: duration.fade, easing: curve.emphasized })
  );
  const layout = useStageLayout(stageSheet, templateFocused, trayHeight);

  // The photo shrinking to stay above the keyboard (useStageLayout's
  // maxHeight) only clears half the problem: the tray below it — field,
  // chips, settings — doesn't move on its own, so without this the
  // keyboard just overlays and hides all of it. Same duration.photoShrink/
  // curve.emphasized pairing as the photo shrink — one coordinated motion,
  // matching the field's own grow/focus-ring timing.
  //
  // useDerivedValue, not useSharedValue + useEffect: the effect version
  // (this file's earlier take) only assigned trayLift.value on the NEXT
  // tick after React committed a new `layout` — a JS-thread round trip that
  // left the tray starting its move one render behind the photo's own
  // layout-driven resize (PhotoStage's insetStyle/scrimStyle read their
  // plain-number props directly inside useAnimatedStyle, no such delay).
  // The visible symptom was the tray's panel still lifted, briefly
  // overlapping the already-larger photo, on dismiss. useDerivedValue
  // recomputes in the same pass as `layout` itself changes, closing that gap.
  const trayLift = useDerivedValue(() =>
    withTiming(layout.trayLift, { duration: duration.photoShrink, easing: curve.emphasized })
  );
  const trayAnimatedStyle = useAnimatedStyle(() => ({
    opacity: trayOpacity.value,
    transform: [{ translateY: -trayLift.value }],
  }));

  // stageLayout.ts's scrimAmount says the photo has honestly shrunk past a
  // "reasonable" size (stage.minPhotoHeight) to leave the tray room above
  // the keyboard — on a small device, the photo and a fully usable tray
  // just don't both fit at a comfortable size. Rather than shrinking the
  // photo further still, dim it: it recedes, the field it's still fully
  // visible above the keyboard. Gated on promptFocused, not scrimAmount
  // alone, so a merely-short window doesn't dim the photo outside the
  // keyboard flow entirely. PhotoStage owns the animation itself (its
  // `dimmed` prop, right below `hasMask`/`comparing` in the same boolean-
  // in, no-focus-awareness shape those already have) — a plain sibling
  // overlay here would sit outside the Skia Canvas's own native compositing
  // layer and hadn't reliably shown up on top of it.
  const needsScrim = templateFocused && layout.scrimAmount > 0;

  const hasMask = maskStrokes.length > 0;
  const vIdx = project?.activeVersionIndex ?? 0;

  const buildMaskSpec = useCallback((): MaskSpec | null => {
    if (!project || maskStrokes.length === 0) return null;
    const crop = project.geometry.crop;
    const croppedWidth = crop ? crop.width * project.source.width : project.source.width;
    const croppedHeight = crop ? crop.height * project.source.height : project.source.height;
    const rotated = project.geometry.rotate === 90 || project.geometry.rotate === 270;
    const sourceW = rotated ? croppedHeight : croppedWidth;
    const sourceH = rotated ? croppedWidth : croppedHeight;
    const box = computeStageBox(sourceW, sourceH, layout.maxWidth, layout.maxHeight);
    return {
      strokes: maskStrokes,
      transform: computeDisplayToSourceTransform(sourceW, sourceH, box.width, box.height),
    };
  }, [project, maskStrokes, layout.maxWidth, layout.maxHeight]);

  // The ordinary editor's Send: the composer's full text, resolved against
  // its attachments exactly as a normalised template prompt is.
  const handleGenerate = useCallback(() => {
    if (!project || !canSend(composerSpec, tpl)) return;
    const creditCost = highQuality ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard;
    if (!useEntitlementStore.getState().canGenerate(creditCost)) {
      navigation.navigate('Paywall');
      return;
    }
    composerRef.current?.dismissKeyboard();
    // Send the un-adjusted pixels of the active version — adjust/rotate stay
    // live view-layers, never baked in here. See plan/05-milestone-1.md
    // Step 29's own note on why (baking + re-applying double-exposes it).
    const maskSpec = buildMaskSpec();
    const text = tpl.fullText.trim();
    const serialized = serializePrompt(text, sendSlots(composerSpec, tpl), { hasMask: maskSpec !== null });
    navigation.navigate('Processing', {
      projectId: project.id,
      sourceVersionId: activeVersion(project).id,
      referenceImageUris: serialized.referenceUris,
      prompt: serialized.prompt,
      mask: maskSpec,
      quality: highQuality ? 'high' : 'standard',
      label: displayLabel(text),
    });
  }, [navigation, project, composerSpec, tpl, buildMaskSpec, highQuality]);

  // ---- Template mode: Send, picks, back ----

  const handleTemplateSend = useCallback(() => {
    if (!project || !spec || !templateStyle) return;
    if (!canSend(spec, tpl)) return;
    const creditCost = highQuality ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard;
    if (!useEntitlementStore.getState().canGenerate(creditCost)) {
      navigation.navigate('Paywall');
      return;
    }
    composerRef.current?.dismissKeyboard();
    // Select area only exists in full-prompt mode, so only it can carry one
    // — and never for a scene template (see `sceneTemplate` below).
    const maskSpec = tpl.mode === 'full' && !sceneTemplate ? buildMaskSpec() : null;
    const text = promptText(spec, tpl);
    const serialized = resolveTemplateSend(spec, text, sendSlots(spec, tpl), { hasMask: maskSpec !== null });
    useTemplateSessionStore.getState().setGenerationError(null);
    templateSentRef.current = true;
    navigation.navigate('Processing', {
      projectId: project.id,
      sourceVersionId: activeVersion(project).id,
      prompt: serialized.prompt,
      mask: maskSpec,
      quality: highQuality ? 'high' : 'standard',
      referenceImageUris: serialized.referenceUris,
      referenceRole: serialized.referenceRole,
      label: tpl.mode === 'guided' && currentIdea(spec, tpl).isTemplate ? templateStyle.name : displayLabel(text),
      template: {
        styleId: templateStyle.id,
        name: templateStyle.name,
        origin: 'editor',
        imageCount: serialized.imageCount,
      },
    });
  }, [project, spec, templateStyle, tpl, highQuality, navigation, buildMaskSpec, sceneTemplate]);

  const requestTemplateFill = useCallback((target: ImageRole | number) => {
    tplDispatch({ type: 'requestFill', slot: typeof target === 'number' ? target : slotForRole(target) });
  }, []);

  // A picked image fills the slot the sheet is bound to. Photo 1 is the one
  // that is not just an attachment: it IS the photo being edited, so a new
  // one becomes a new project (and the session's photo, so Template upload
  // shows it on the way back).
  const fillPickedImage = useCallback(
    async (picked: PickedImage & { thumbUri?: string }, origin: TemplatePhoto['origin']) => {
      const pick = tpl.pick;
      if (!pick) return;
      try {
        if (pick.slot === PHOTO_SLOT) {
          const photo: TemplatePhoto = { uri: picked.uri, width: picked.width, height: picked.height, origin };
          const session = useTemplateSessionStore.getState();
          if (session.styleId === templateStyleId) session.setPhoto(photo);
          const next = await ensureTemplateProject(photo);
          navigation.setParams({ projectId: next.id });
          tplDispatch({ type: 'fillSlot', slot: PHOTO_SLOT, attachment: { uri: PROJECT_PHOTO } });
          return;
        }
        tplDispatch({ type: 'fillSlot', slot: pick.slot, attachment: { uri: picked.uri, thumbUri: picked.thumbUri } });
      } catch {
        Alert.alert("Couldn't use this photo", 'Please try another one.');
      }
    },
    [tpl.pick, templateStyleId, navigation]
  );

  const pickFromSource = useCallback(
    async (source: 'library' | 'camera') => {
      try {
        const picked = await (source === 'library' ? pickImageFromLibrary() : pickImageFromCamera());
        if (picked) await fillPickedImage(picked, source);
      } catch (err) {
        Alert.alert('Could not add the photo', err instanceof Error ? err.message : 'Please try again.');
      }
    },
    [fillPickedImage]
  );

  // "Back from editor: … prompt edits are discarded (confirm with an alert
  // if blanks or full text were changed)."
  useEffect(() => {
    if (!isTemplate || !tpl.dirty) return;
    return navigation.addListener('beforeRemove', (e) => {
      if (templateSentRef.current) return;
      e.preventDefault();
      Alert.alert('Discard your prompt changes?', 'Your photo is kept. The changes you made to the prompt are not.', [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
      ]);
    });
  }, [isTemplate, tpl.dirty, navigation]);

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

  // Deletes one step from history — unlike Start over, every other version
  // is untouched. Confirmed here (same reasoning as MenuSheet's own Start
  // over confirm): a destructive, no-undo action needs its own native
  // confirm rather than trusting the sheet button alone.
  const handleDeleteVersion = useCallback(
    (versionId: string) => {
      const current = useProjectStore.getState().current;
      const version = current?.versions.find((v) => v.id === versionId);
      if (!current || !version) return;

      Alert.alert('Delete this step?', 'This step is removed from your edit history. This cannot be undone.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            deleteVersion(versionId);
            const updated = useProjectStore.getState().current;
            if (updated) gcPrunedVersionFiles(updated);
            deleteRemoteVersion(current.remoteId, version.remoteId).catch(() => {
              // The local step is already gone — this is a best-effort sync
              // of the server copy, surfaced as a notice rather than
              // blocking an action the user already confirmed and saw
              // happen. Nothing here retries; a future edit or delete on
              // this project gets another chance to reach the server.
              Alert.alert(
                'Removed on this device',
                "This step is gone from your history, but we couldn't confirm it was removed from our servers."
              );
            });
          },
        },
      ]);
    },
    [deleteVersion]
  );

  // `!hasMask` used to be in here, so selecting an area silently turned
  // compare off. That was a workaround for PhotoStage's compare branch not
  // drawing the mask (BeforeAfterSlider renders no MaskCanvas), not a
  // decision — and it cost the case where you most want both: judging a new
  // selection against what the last edit already did. PhotoStage now draws
  // the painted area over the compare view too, so the gate can go.
  const rawCanCompare = !!project && projectHasEdits(project) && !masking;
  const [canCompare, setCanCompare] = useState(rawCanCompare);
  useEffect(() => {
    if (rawCanCompare) {
      setCanCompare(true);
      return;
    }
    const timer = setTimeout(() => setCanCompare(false), COMPARE_RELEASE_MS);
    return () => clearTimeout(timer);
  }, [rawCanCompare]);

  if (!project) return <View style={styles.loading} />;

  const active = activeVersion(project);
  const original = originalVersion(project);
  const crop = project.geometry.crop;
  const croppedWidth = crop ? crop.width * project.source.width : project.source.width;
  const croppedHeight = crop ? crop.height * project.source.height : project.source.height;
  const isRotated = project.geometry.rotate === 90 || project.geometry.rotate === 270;
  const stageSourceWidth = isRotated ? croppedHeight : croppedWidth;
  const stageSourceHeight = isRotated ? croppedWidth : croppedHeight;

  // Comparable the moment there's anything to compare against (domain/
  // selectors.ts's hasEdits) — masking still owns the stage's gesture
  // surface while it's active (its own pan conflicts with peek/drag), so
  // it's excluded too. `comparing` (passed straight through) mounts
  // PhotoStage's BeforeAfterSlider automatically once that's true, so
  // long-press-to-peek at the original and the ORIGINAL/AFTER corner tags
  // always work without the compare icon — `dividerEnabled` is the
  // separate, explicit layer on top: only that icon's own press shows the
  // persistent draggable divider.
  // Excluding `hasMask` for the same reason `masking` already is: while
  // there's a fresh, ungenerated mask pending, the user needs to actually
  // SEE it (the persisted ember overlay + "Area ✕" chip, both drawn by the
  // plain single-image branch below) — mounting BeforeAfterSlider instead
  // hid both completely for any project that already had a prior edit,
  // since that branch doesn't render MaskCanvas at all. Once the mask is
  // cleared or generated (maskStrokes empties either way), auto-compare
  // resumes exactly as before.
  // Latched OFF, not read raw. projectHasEdits is computed from the LIVE
  // adjustment values (selectors.ts's hasEdits: adjustmentsAreNeutral),
  // which means scrubbing the Brightness slider back and forth across zero
  // flips it several times a second. Every one of those flips swapped
  // PhotoStage between its single-image branch and BeforeAfterSlider —
  // tearing down one Skia Canvas and building another each time — and the
  // stage went black for the 60-570ms each rebuild took. On screen that was
  // a photo strobing black while you dragged a slider, plus the header's
  // compare icon blinking in and out beside it.
  //
  // Turning compare ON is still instant (the first move off zero IS an
  // edit); it is only the release that waits, long enough to sit out a
  // scrub through zero but short enough that a deliberate Reset reads as
  // immediate. Nothing downstream has to know: both the stage and the
  // header icon read this one value.
  const comparing = canCompare;
  const dividerEnabled = compareOn && canCompare;

  // ---- Template mode view state ----
  // Slot 1 is drawn from the project itself (PROJECT_PHOTO above).
  const projectThumb = resolveProjectPath(project.id, active.thumbPath);
  const displaySlots: SlotState = { ...tpl.slots };
  if (displaySlots[PHOTO_SLOT]) displaySlots[PHOTO_SLOT] = { uri: projectThumb };
  const tplView: TemplateEditorState = { ...tpl, slots: displaySlots };
  const guided = tpl.mode === 'guided';
  const photoMissing = isTemplate && !tpl.slots[PHOTO_SLOT];
  const stackItems = stackSlots(composerSpec, tpl).map((slot) => ({
    slot,
    label: slotLabel(tpl, slot),
    attachment: displaySlots[slot]!,
  }));
  const ideaChips =
    spec && guided && !templateFocused ? (
      <>
        {/* Only while the guided sentence is in charge: once "Edit as text"
            is tapped the user is writing their own prompt, and a thumbnail
            of the template they have left behind would be stale. */}
        {templateStyle?.heroUri ? <TemplatePreview uri={templateStyle.heroUri} /> : null}
        <IdeaChips
          ideas={spec.ideas}
          selectedIndex={tpl.ideaIndex}
          onSelect={(index) => tplDispatch({ type: 'selectIdea', index })}
        />
      </>
    ) : null;
  const refNeeded =
    spec !== null && REFERENCE_SLOT in tpl.slots && missingSlots(spec, tpl).includes(REFERENCE_SLOT);
  const dropZoneSubtitle = refNeeded
    ? `The template needs your photo and ${spec?.copy.refNeed}.`
    : REFERENCE_SLOT in tpl.slots
      ? 'The template needs a photo to edit. Your reference is kept.'
      : 'The template needs a photo to edit.';
  let pickContent: PickSheetContent | null = null;
  if (tpl.pick) {
    const copy = pickCopy(composerSpec, tpl, tpl.pick);
    const role: ImageRole | null =
      tpl.pick.slot === PHOTO_SLOT ? 'photo' : tpl.pick.slot === REFERENCE_SLOT ? 'ref' : null;
    const excerpt =
      guided && role && !tpl.pick.extra ? promptExcerpt(currentIdea(composerSpec, tpl).segments, role, tpl.blanks) : null;
    pickContent = {
      ...copy,
      excerpt: excerpt ? { ...excerpt, label: role === 'photo' ? 'Photo 1' : 'Reference' } : null,
    };
  }

  return (
    <View style={styles.container}>
      {photoMissing ? (
        <View style={[styles.dropZoneArea, { paddingTop: layout.topInset }]}>
          <PhotoDropZone subtitle={dropZoneSubtitle} onPress={() => requestTemplateFill(PHOTO_SLOT)}>
            {ideaChips}
          </PhotoDropZone>
        </View>
      ) : (
      <PhotoStage
        maxWidth={layout.maxWidth}
        maxHeight={layout.maxHeight}
        renderMaxHeight={layout.restingMaxHeight}
        sourceWidth={stageSourceWidth}
        sourceHeight={stageSourceHeight}
        rotate={project.geometry.rotate}
        flipH={project.geometry.flipH}
        flipV={project.geometry.flipV}
        crop={crop}
        topInset={layout.topInset}
        imageUri={resolveProjectPath(project.id, stageRelativePath(active))}
        adjustColorMatrix={adjustColorMatrix}
        versionLabel={vIdx === 0 ? 'ORIGINAL' : `VERSION ${vIdx} OF ${project.versions.length - 1}`}
        hasMask={hasMask}
        overlay={ideaChips}
        // No onClearMask: the tray's Select area row has the clear button,
        // so the photo keeps only the plain AREA SELECTED label.
        comparing={comparing}
        dividerEnabled={dividerEnabled}
        compareBeforeUri={resolveProjectPath(project.id, stageRelativePath(original))}
        compareBeforeLabel={vIdx > 1 ? 'ORIGINAL' : 'BEFORE'}
        maskStrokes={maskStrokes}
        dimmed={needsScrim}
      />
      )}

      <View style={[styles.header, { top: insets.top }]} pointerEvents="box-none">
        {/* Three icon-only 44px circles. Each one is a bare glyph — a
            chevron, two overlapping squares, three dots — with no text
            anywhere inside it, so the label IS the control. */}
        <GlassButton
          blurKey="headerCircle"
          tint={colors.tray}
          size={44}
          accessibilityLabel="Go back"
          onPress={() => navigation.goBack()}
        >
          <ChevronBackIcon size={17} />
        </GlassButton>
        <View style={styles.headerRight}>
          {!subscribed && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Upgrade to Pro"
              accessibilityHint="Opens PhotoPilot Pro plans and pricing"
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              style={styles.upgradeButton}
              onPress={() => navigation.navigate('Paywall')}
            >
              <DiamondIcon size={16} />
            </Pressable>
          )}
          {/* Same as Home's pill: tapping it opens the paywall. */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${creditsLabel}. View plans`}
            accessibilityHint="Opens plans and ways to earn credits"
            hitSlop={{ top: 6, bottom: 6 }}
            style={styles.creditsPill}
            onPress={() => navigation.navigate('Paywall')}
          >
            <AppText variant="creditPill" color={colors.bone} numberOfLines={1}>
              {pillLabel}
            </AppText>
          </Pressable>
          {canCompare && (
            <GlassButton
              blurKey="headerCircle"
              tint={colors.tray}
              size={44}
              accessibilityLabel="Compare with the original"
              accessibilityHint="Shows a draggable divider between the original photo and your edit"
              // The ONLY visual cue for on/off is the glyph turning ember.
              accessibilityState={{ selected: compareOn }}
              onPress={() => setCompareOn((on) => !on)}
            >
              <CompareIcon size={19} color={compareOn ? colors.ember : undefined} />
            </GlassButton>
          )}
          <GlassButton
            blurKey="headerCircle"
            tint={colors.tray}
            size={44}
            accessibilityLabel="More options"
            accessibilityHint="Save your photo, edit history, basic adjustments and start over"
            onPress={() => setActiveSheet('menu')}
          >
            <KebabIcon size={19} />
          </GlassButton>
        </View>
      </View>

      {/* The tray's slot: the Select area pill floating over the stage,
          then the solid panel. Measured as one, so the photo's budget
          (useStageLayout) leaves room for the pill too. */}
      <Animated.View
        // Measured at REST only. Hidden (height 0) or focused (Select area
        // and the tool row gone), the tray reports a different height, which
        // moved restingMaxHeight — and PhotoStage snaps, rather than eases,
        // when that moves. That was the photo jumping as the sheet opened
        // and closed.
        onLayout={(e) => {
          if (stageSheet || templateFocused || e.nativeEvent.layout.height <= 0) return;
          setTrayHeight(e.nativeEvent.layout.height - insets.bottom);
        }}
        pointerEvents={stageSheet ? 'none' : 'auto'}
        style={trayAnimatedStyle}
      >
        {/* Gone while the prompt is focused, like the tool row below. A
            guided or scene template has no Select area: the idea chips are
            the controls there, and a scene template edits the reference,
            which a brush on Photo 1 cannot mark. */}
        {!templateFocused && (!isTemplate || (!guided && !sceneTemplate)) && (
          <View style={styles.areaSlot}>
            <SelectAreaButton
              onPress={openMask}
              hasMask={hasMask}
              onClearMask={() => {
                setMaskStrokes([]);
                setMaskRedoStack([]);
              }}
            />
          </View>
        )}
        <View style={[styles.tray, styles.templateTray, { paddingBottom: (templateFocused ? 12 : 16) + insets.bottom }]}>
          {/* Gone while the prompt is focused, so the field has the tray to
              itself above the keyboard. Guided template mode has none. */}
          {!templateFocused && (!isTemplate || !guided) && (
            <EditTools
              onTool={handleTool}
              changed={{
                brightness: project.adjustments.brightness !== 0,
                contrast: project.adjustments.contrast !== 0,
                saturation: project.adjustments.saturation !== 0,
                warmth: project.adjustments.warmth !== 0,
                crop: project.geometry.crop !== null,
                rotate: project.geometry.rotate !== 0 || project.geometry.flipH || project.geometry.flipV,
              }}
            />
          )}
          <TemplateComposer
            ref={composerRef}
            spec={composerSpec}
            state={tplView}
            dispatch={tplDispatch}
            stackItems={stackItems}
            highQuality={highQuality}
            onHighQualityChange={setHighQuality}
            cost={highQuality ? EDIT_CREDIT_COST.high : EDIT_CREDIT_COST.standard}
            sendEnabled={canSend(composerSpec, tpl)}
            onSend={isTemplate ? handleTemplateSend : handleGenerate}
            error={isTemplate ? templateError : null}
            onRetry={handleTemplateSend}
            focused={templateFocused}
            onFocusChange={setTemplateFocused}
            onRequestFill={requestTemplateFill}
            // The ordinary editor is open ON Photo 1; it is not an attachment
            // the tray can take away.
            lockedSlots={isTemplate ? [] : [PHOTO_SLOT]}
          />
        </View>
      </Animated.View>

      <Scrim
        visible={activeSheet !== null && activeSheet !== 'adjust' && activeSheet !== 'advanced'}
        accessibilityLabel={activeSheet ? `Close ${SHEET_TITLE[activeSheet]}` : 'Close'}
        onPress={() => setActiveSheet(null)}
      />
      <BottomSheet
        open={activeSheet !== null}
        // The menu is 308 here and 260 on Result: this screen's MenuSheet
        // has a fourth row (Save) and the sheet's height is fixed, not
        // measured — one touch.listRow (48) more. Spelled out per sheet
        // rather than left to the fallback, so adding a sheet later cannot
        // silently inherit the menu's height.
        height={
          sheetContent === 'adjust' ? 336 : sheetContent === 'history' ? 340 : sheetContent === 'menu' ? 308 : 260
        }
        accessibilityLabel={sheetContent ? SHEET_TITLE[sheetContent] : undefined}
        onDismiss={() => setActiveSheet(null)}
      >
        {sheetContent === 'adjust' && (
          <AdjustSheet
            key={adjustOpenCount}
            adjustments={project.adjustments}
            rotate={project.geometry.rotate}
            flipH={project.geometry.flipH}
            flipV={project.geometry.flipV}
            cropped={project.geometry.crop !== null}
            adjustValues={adjustValues}
            onAdjustmentChange={handleAdjustmentChange}
            onReset={handleReset}
            onDone={() => setActiveSheet(null)}
            onRotate={(direction: RotateDirection) =>
              setGeometry({
                rotate: ((project.geometry.rotate + (direction === 'right' ? 90 : 270)) % 360) as
                  | 0
                  | 90
                  | 180
                  | 270,
              })
            }
            onFlipToggle={(axis: FlipAxis) =>
              setGeometry(
                axis === 'horizontal'
                  ? { flipH: !project.geometry.flipH }
                  : { flipV: !project.geometry.flipV }
              )
            }
            onOpenCrop={openCrop}
            initialTool={adjustTool}
          />
        )}
        {sheetContent === 'history' && (
          <HistorySheet
            rows={historyRows}
            onGoBack={(index) => {
              goToVersion(index);
              setActiveSheet(null);
            }}
            onDelete={handleDeleteVersion}
          />
        )}
        {sheetContent === 'menu' && (
          <MenuSheet
            requiresAd={!useEntitlementStore.getState().subscribed && adsConfigured()}
            editCount={editCount(project)}
            saving={saving}
            // Close first, then save. The toast lands at bottom:106 — right
            // where a sheet that is still animating out still is — and
            // plan/07 §2.5 is explicit that it must not appear over one.
            onSave={() => {
              setActiveSheet(null);
              save(project);
            }}
            onEditHistory={() => setActiveSheet('history')}
            onBasicAdjustments={() => openAdjust('brightness')}
            onStartOver={() => {
              handleReset();
              goToVersion(0);
              setActiveSheet(null);
            }}
          />
        )}
      </BottomSheet>

      {/* The + tile's picker (Recent / Choose from Photos / Take a Photo) —
          the ordinary editor's way to attach images as well as a template's. */}
        <ImagePickSheet
          open={tpl.pick !== null}
          content={pickContent}
          onPickRecent={(photo) => fillPickedImage(photo, 'recent')}
          onChoosePhotos={() => pickFromSource('library')}
          onTakePhoto={() => pickFromSource('camera')}
          onCancel={() => tplDispatch({ type: 'cancelPick' })}
        />

      {/* Rendered LAST (not gated by an early `if (masking) return`) so it
          paints on top of the header/stage/tray/sheets above purely by
          render order — this app's own established z-order convention (see
          BottomSheet.tsx's header) — while they stay mounted, unchanged,
          underneath it. That's what makes `masking`'s own fade a real
          cross-fade onto the SAME visible photo rather than a hard cut to a
          freshly mounting screen: design_handoff_brush_mask_edit_flow's own
          README calls for exactly that ("push mask mode: cross-fade + 150ms
          scrim fade in"), which the previous full-screen-replace version of
          this branch never actually built — see `masking`'s own comment,
          and `openMask`/`closeMask` above, for the state half of this. */}
      {masking && (
        <Animated.View style={[StyleSheet.absoluteFill, maskOverlayStyle]}>
          <BrushMaskScreen
            imageUri={resolveProjectPath(project.id, stageRelativePath(active))}
            sourceWidth={stageSourceWidth}
            sourceHeight={stageSourceHeight}
            rotate={project.geometry.rotate}
            flipH={project.geometry.flipH}
            flipV={project.geometry.flipV}
            crop={crop}
            adjustColorMatrix={adjustColorMatrix}
            initialStrokes={maskStrokes}
            initialRedoStack={maskRedoStack}
            onDone={({ strokes, redoStack }) => {
              setMaskStrokes(strokes);
              setMaskRedoStack(redoStack);
              closeMask();
            }}
            onCancel={closeMask}
          />
        </Animated.View>
      )}

      {/* Same layer, same reasoning as the mask overlay above. The crop
          committed here is the ONLY write to project.geometry.crop in the
          whole flow: CropScreen holds its rect locally while you drag it,
          precisely so PhotoStage's box-reshape animation runs once, on the
          way back, instead of on every touch sample. */}
      {/* Over everything but the full-screen tools, and never on top of a
          sheet, the brush, crop or the keyboard. */}
      {tourPending &&
        trayHeight !== undefined &&
        activeSheet === null &&
        !masking &&
        !cropping &&
        !templateFocused && (
          <EditorTour trayHeight={trayHeight} bottomInset={insets.bottom} onDone={finishTour} />
        )}

      {cropping && (
        <Animated.View style={[StyleSheet.absoluteFill, cropOverlayStyle]}>
          <CropScreen
            imageUri={resolveProjectPath(project.id, stageRelativePath(active))}
            sourceWidth={project.source.width}
            sourceHeight={project.source.height}
            rotate={project.geometry.rotate}
            flipH={project.geometry.flipH}
            flipV={project.geometry.flipV}
            crop={crop}
            adjustColorMatrix={adjustColorMatrix}
            onDone={(next) => {
              setGeometry({ crop: next });
              closeCrop();
            }}
            onCancel={closeCrop}
          />
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  loading: {
    flex: 1,
    backgroundColor: colors.stage,
  },
  header: {
    position: 'absolute',
    left: 14,
    right: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  upgradeButton: {
    width: 32,
    height: 32,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chipGlass,
  },
  creditsPill: {
    height: 32,
    paddingHorizontal: 12,
    borderRadius: radii.pill,
    justifyContent: 'center',
    backgroundColor: colors.chipGlass,
  },
  tray: {
    backgroundColor: colors.tray,
    borderTopLeftRadius: radii.sheetTop,
    borderTopRightRadius: radii.sheetTop,
    borderTopWidth: 1,
    borderTopColor: colors.hairlineDark,
    paddingHorizontal: 18,
    paddingVertical: 16,
    gap: 10,
  },
  areaSlot: {
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  /** Design/design_handoff_template_upload_flow 1e's panel: 18/16 padding,
   *  the solid panel fill, 14pt between rows (the composer's own gap). */
  templateTray: {
    backgroundColor: '#151413',
    borderTopColor: 'rgba(255,255,255,0.08)',
    paddingTop: 18,
    paddingHorizontal: 16,
  },
  dropZoneArea: {
    flex: 1,
  },
});
