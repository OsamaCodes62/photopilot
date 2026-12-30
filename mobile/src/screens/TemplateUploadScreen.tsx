// mobile/src/screens/TemplateUploadScreen.tsx
//
// Frames 1b-1d and 1n of `Design/design_handoff_template_upload_flow`.
// Pushed by StyleDetail's "Use this style": the template's reference on top,
// a slot for the user's own photo under it, and two ways on — Generate (runs
// the template straight away, through Processing) or Edit in editor (the
// guided editor, with the photo, the reference and the template's sentence
// already in place).
//
// The photo lives in state/templateSessionStore.ts rather than here, because
// the editor can replace it ("Editor back -> Template upload (ready), photo
// retained" has to show the NEW photo) and because a failed generation comes
// back to this screen with its error. This screen owns that session: it
// begins it on mount and ends it when popped, which is what "Back on
// Template upload -> pop to Style detail; discard the picked photo" means.
//
// The picked photo is only a local uri until Generate or Edit in editor is
// tapped. That is when it becomes a real project (domain/createProject.ts),
// and not at pick time: picking, replacing and removing a photo here should
// leave nothing behind in Projects. Once made, the project is kept for as
// long as the same photo is, so coming back from the editor and tapping
// Generate runs on that project instead of importing the photo again.
//
// Offline (1n) is non-blocking: picking still works — it is local, and the
// upload happens at send time — and only Generate turns off, labelled "No
// connection", until the connection comes back on its own.
//
// A template with `referenceIsPhoto` (a text-only edit of its own reference)
// needs nothing from the user: the reference IS the photo, set as the
// session's photo on arrival, and the "Your photo" slot is not shown — the
// reference card takes its height, so the buttons stay where they are.
//
// A template whose sentence has blanks (the words on a banner, a caption, a
// username) asks for them HERE too — so "photo and text" is one screen, not a
// trip to the editor — and gets a different layout for it. The images fill
// the top of the screen (reference over photo, each taking half,
// stacked full width, or the reference alone when no photo is needed), and the text
// fields, Generate and Edit in editor sit in a panel docked to the bottom,
// the editor's own bottom-panel treatment. The panel is a KeyboardStickyView:
// it rides up WITH the keyboard, and the images behind it dim under a scrim
// that follows the keyboard's own progress (tap it to put the keyboard
// away). A text-only template focuses its first field once the push has
// landed, so the keyboard is already up. A template with no blanks keeps the
// handoff's original stacked layout below.
//
// The action block sits directly under the slot rather than pinned to the
// bottom — "Remaining screen height below is intentional empty breathing
// space." Hence a ScrollView (small phones still reach Generate) with no
// flex spacer before the buttons.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image as RNImage, Keyboard, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { KeyboardStickyView, useReanimatedKeyboardAnimation } from 'react-native-keyboard-controller';
import { Image } from 'expo-image';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { bone, colors, paywall, press, radii, white } from '../design';
import { AppText } from '../design/components/AppText';
import { PlaceholderImage } from '../design/components/PlaceholderImage';
import { PrimaryButton } from '../design/components/PrimaryButton';
import { usePressScale } from '../design/components/usePressScale';
import { ChevronBackIcon } from '../design/icons/chevronBack';
import { ChevronDisclosureIcon } from '../design/icons/chevronDisclosure';
import { CloseIcon } from '../design/icons/close';
import { PlusIcon } from '../design/icons/plus';
import { SparkleIcon } from '../design/icons/sparkle';
import { templateFor } from '../domain/styleCatalog';
import type { Style } from '../domain/styleCatalog';
import {
  PHOTO_SLOT,
  PARTNER_SLOT,
  REFERENCE_SLOT,
  composeText,
  displayLabel,
  resolveTemplateSend,
  slotsUsedBy,
} from '../domain/templates';
import type { BlankValues, SlotMap } from '../domain/templates';
import { TemplateTextFields } from '../features/template-editor/TemplateTextFields';
import { effectiveValues, fieldsOf, firstIssue, inputsReady } from '../domain/templateInputs';
import type { TemplateTextFieldsHandle } from '../features/template-editor/TemplateTextFields';
import { pickImageFromCamera, pickImageFromLibrary } from '../platform/pickImage';
import type { PickedImage } from '../platform/pickImage';
import { useKeyboardHeight } from '../platform/useKeyboardHeight';
import { PhotoSourceSheet } from '../sheets/PhotoSourceSheet';
import { useEntitlementStore } from '../state/entitlementStore';
import { useStyleCatalogStore } from '../state/styleCatalogStore';
import { useTemplateSessionStore } from '../state/templateSessionStore';
import type { TemplatePhoto } from '../state/templateSessionStore';
import type { RootStackParamList } from '../app/routes';
import { ensureTemplateProject, qualityForCost } from '../features/template-editor/templateProject';

type Props = NativeStackScreenProps<RootStackParamList, 'TemplateUpload'>;

/** One shared empty value: a selector returning a fresh `{}` each call made
 *  zustand see a new snapshot on every read — React's "getSnapshot should
 *  be cached" loop — whenever the session was not (yet) for this style. */
const NO_BLANKS: BlankValues = {};

const REFERENCE_HEIGHT = 318;
/** The same height empty and filled, so picking a photo never shifts the
 *  buttons under it. */
const SLOT_HEIGHT = 200;
/** A couple template: the reference above, two photos side by side below. */
const COUPLE_REFERENCE_HEIGHT = 300;
const COUPLE_SLOT_HEIGHT = 210;

/** The template's own sentence (first idea), with whatever was typed into
 *  its blanks here, resolved to a model prompt — what Generate sends. */
function presetRequest(style: Style, blanks: BlankValues, partnerUri: string | null) {
  const spec = templateFor(style);
  const idea = spec.ideas[0];
  const slots: SlotMap = { [PHOTO_SLOT]: { uri: 'source' } };
  const used = slotsUsedBy(idea.segments);
  if (style.heroUri && used.includes(REFERENCE_SLOT)) {
    slots[REFERENCE_SLOT] = { uri: style.heroUri };
  }
  if (partnerUri && used.includes(PARTNER_SLOT)) {
    slots[PARTNER_SLOT] = { uri: partnerUri };
  }
  const text = composeText(idea.segments, blanks, spec.inputs);
  return { text, ...resolveTemplateSend(spec, text, slots, { hasMask: false }) };
}

export function TemplateUploadScreen({ route, navigation }: Props) {
  const insets = useSafeAreaInsets();
  const styleId = route.params.styleId;
  const purpose = route.params.purpose ?? 'edit';
  const style = useStyleCatalogStore((s) => s.styleById(styleId));
  const credits = useEntitlementStore((s) => s.credits);
  const photo = useTemplateSessionStore((s) => (s.styleId === styleId ? s.photo : null));
  const setPhoto = useTemplateSessionStore((s) => s.setPhoto);
  const partner = useTemplateSessionStore((s) => (s.styleId === styleId ? s.partner : null));
  const setPartner = useTemplateSessionStore((s) => s.setPartner);
  const sessionError = useTemplateSessionStore((s) =>
    s.styleId === styleId && s.generationError?.origin === 'upload' ? s.generationError.message : null
  );

  const [sheetOpen, setSheetOpen] = useState(false);
  // Which of a couple template's two photos the open sheet is filling.
  const [sheetFor, setSheetFor] = useState<'photo' | 'partner'>('photo');
  // "Edit in editor" with no photo yet opens the sheet first; this routes
  // that pick straight to the editor instead of stopping at the ready state.
  const [pendingEditor, setPendingEditor] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const error = localError ?? sessionError;
  const spec = style ? templateFor(style) : null;
  const referenceIsPhoto = spec?.referenceIsPhoto === true;
  // A couple template wants two people: your photo and your partner's.
  const isCouple = spec?.referenceRole === 'couple';
  const referenceUri = style?.heroUri ?? null;
  const templateSegments = spec?.ideas[0].segments ?? [];
  const fields = fieldsOf(templateSegments, spec?.inputs);
  const blankValues = useTemplateSessionStore((s) => (s.styleId === styleId ? s.blanks : NO_BLANKS));
  const setBlank = useTemplateSessionStore((s) => s.setBlank);
  const fieldsRef = useRef<TemplateTextFieldsHandle>(null);
  const hasText = fields.length > 0;
  const keyboardUp = useKeyboardHeight() > 0;
  const windowHeight = useWindowDimensions().height;
  // A form with a list or several fields is taller than the panel can be: it
  // scrolls inside a capped height rather than pushing the photo off screen.
  const tallForm = fields.length > 2 || fields.some((f) => f.input.kind !== 'text');

  useEffect(() => {
    useTemplateSessionStore.getState().begin(styleId, purpose);
    return () => useTemplateSessionStore.getState().end(styleId);
  }, [purpose, styleId]);

  // A reference that came from the catalogue is fetched to a real file now if
  // the background download has not reached it yet (a no-op for a bundled one).
  useEffect(() => {
    void useStyleCatalogStore.getState().ensureReference(styleId);
  }, [styleId]);

  // The reference as Photo 1. After `begin`, which resets the session's
  // photo — effects run in order, so this one's `setPhoto` lands second.
  useEffect(() => {
    if (!referenceIsPhoto || !referenceUri) return;
    // Still a link, not a file: project import copies files and cannot read a
    // link. `ensureReference` swaps the style's picture for the file, which
    // re-runs this.
    if (/^https?:/i.test(referenceUri)) return;
    let live = true;
    RNImage.getSize(
      referenceUri,
      (width, height) => {
        if (live) setPhoto({ uri: referenceUri, width, height, origin: 'library' });
      },
      () => {
        if (live) setLocalError("Couldn't load this template. Try again.");
      }
    );
    return () => {
      live = false;
    };
  }, [referenceIsPhoto, referenceUri, setPhoto]);

  // Text is all a text-only template needs, so the keyboard comes up with
  // the screen. After the push has settled, not on mount: focusing mid-push
  // slides the keyboard in under a screen that is still moving.
  useEffect(() => {
    if (!referenceIsPhoto || !hasText) return;
    return navigation.addListener('transitionEnd', (e) => {
      if (!e.data.closing) fieldsRef.current?.focusFirst();
    });
  }, [hasText, navigation, referenceIsPhoto]);

  const clearErrors = useCallback(() => {
    setLocalError(null);
    useTemplateSessionStore.getState().setGenerationError(null);
  }, []);

  const openEditor = useCallback(
    async (picked: TemplatePhoto) => {
      if (!style) return;
      setBusy(true);
      clearErrors();
      try {
        const project = await ensureTemplateProject(picked);
        navigation.navigate('Editor', { projectId: project.id, templateStyleId: style.id });
      } catch {
        setLocalError("Couldn't use this photo. Try again.");
      } finally {
        setBusy(false);
      }
    },
    [clearErrors, navigation, style]
  );

  const handlePick = useCallback(
    async (pick: () => Promise<PickedImage | null>, origin: TemplatePhoto['origin']) => {
      const toEditor = pendingEditor;
      setSheetOpen(false);
      setPendingEditor(false);
      try {
        const picked = await pick();
        if (!picked) return;
        const next = { ...picked, origin };
        clearErrors();
        if (sheetFor === 'partner') {
          setPartner(next);
          return;
        }
        setPhoto(next);
        if (toEditor) await openEditor(next);
      } catch (e) {
        setLocalError(e instanceof Error ? e.message : "Couldn't open that photo. Try again.");
      }
    },
    [clearErrors, openEditor, pendingEditor, setPartner, setPhoto, sheetFor]
  );

  const closeSheet = useCallback(() => {
    setSheetOpen(false);
    setPendingEditor(false);
  }, []);

  if (!style) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <NavRow title="" onBack={() => navigation.goBack()} />
        <View style={styles.missing}>
          <AppText variant="secondary" color={colors.boneSecondary}>
            This style is no longer available.
          </AppText>
        </View>
      </View>
    );
  }

  const hasCredits = credits >= style.creditCost;
  const ready = photo !== null;
  // A field left empty sends the template's own sample.
  const sendBlanks = effectiveValues(fields, blankValues);
  const textReady = inputsReady(templateSegments, sendBlanks, spec?.inputs);
  const issue = textReady ? null : firstIssue(templateSegments, sendBlanks, spec?.inputs);
  const issueLabel = issue ? fields.find((f) => f.key === issue.key) : null;
  const canGenerate = ready && (!isCouple || partner !== null) && textReady && !busy;

  const handleGenerate = async () => {
    if (!photo || !canGenerate) return;
    if (!useEntitlementStore.getState().canGenerate(style.creditCost)) {
      navigation.navigate('Paywall');
      return;
    }
    setBusy(true);
    clearErrors();
    try {
      const project = await ensureTemplateProject(photo);
      const request = presetRequest(style, sendBlanks, partner?.uri ?? null);
      navigation.navigate('Processing', {
        projectId: project.id,
        // The ORIGINAL, even if an editor trip left later versions: Generate
        // applies the template to the user's photo, not to an earlier edit.
        sourceVersionId: project.versions[0].id,
        prompt: request.prompt,
        mask: null,
        quality: qualityForCost(style.creditCost),
        referenceImageUris: request.referenceUris,
        referenceRole: request.referenceRole,
        label: displayLabel(request.text),
        template: { styleId: style.id, name: style.name, origin: 'upload', imageCount: request.imageCount },
      });
    } catch {
      setLocalError("Couldn't use this photo. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const handleEditor = () => {
    if (busy) return;
    if (photo) {
      openEditor(photo);
      return;
    }
    // Still sizing the reference — there is no photo of the user's to ask for.
    if (referenceIsPhoto) return;
    setPendingEditor(true);
    setSheetOpen(true);
  };

  const pair = hasText && !referenceIsPhoto;

  const images = (
    <View style={hasText ? styles.stack : null}>
      <View
        style={[
          styles.referenceCard,
          hasText ? styles.fill : isCouple ? styles.referenceCouple : styles.reference,
          !hasText && referenceIsPhoto && styles.referenceAlone,
        ]}
      >
        <PlaceholderImage
          uri={style.heroUri}
          tone="dark"
          // Shown whole: a cropped reference hides half of what the
          // template makes.
          fit="contain"
          label={'TEMPLATE REFERENCE\nSTYLE HERO · 3:4'}
        />
        <GlassTag label={referenceIsPhoto ? 'THE PHOTO' : 'REFERENCE'} style={styles.tagTopLeft} />
        {referenceIsPhoto && error ? <ErrorBubble message={error} wide /> : null}
      </View>

      {referenceIsPhoto ? null : isCouple ? (
        <View style={[styles.pairRow, pair && styles.fill]}>
          <View style={styles.pairCell}>
            {photo ? (
              <PhotoCard
                uri={photo.uri}
                fill={pair}
                error={error}
                label="YOUR PHOTO"
                compact
                onRemove={() => {
                  setPhoto(null);
                  clearErrors();
                }}
                onReplace={() => {
                  setSheetFor('photo');
                  setSheetOpen(true);
                }}
              />
            ) : (
              <AddPhotoSlot
                fill={pair}
                error={error}
                label="YOUR PHOTO"
                title="Add your photo"
                compact
                onPress={() => {
                  setSheetFor('photo');
                  setSheetOpen(true);
                }}
              />
            )}
          </View>
          <View style={styles.pairCell}>
            {partner ? (
              <PhotoCard
                uri={partner.uri}
                fill={pair}
                error={null}
                label="PARTNER'S PHOTO"
                compact
                removeLabel="Remove partner's photo"
                onRemove={() => setPartner(null)}
                onReplace={() => {
                  setSheetFor('partner');
                  setSheetOpen(true);
                }}
              />
            ) : (
              <AddPhotoSlot
                fill={pair}
                error={null}
                label="PARTNER'S PHOTO"
                title="Add your partner's photo"
                hint="Both faces should be clear"
                compact
                onPress={() => {
                  setSheetFor('partner');
                  setSheetOpen(true);
                }}
              />
            )}
          </View>
        </View>
      ) : photo ? (
        <PhotoCard
          uri={photo.uri}
          fill={pair}
          error={error}
          onRemove={() => {
            setPhoto(null);
            clearErrors();
          }}
          onReplace={() => {
            setSheetFor('photo');
            setSheetOpen(true);
          }}
        />
      ) : (
        <AddPhotoSlot
          fill={pair}
          error={error}
          onPress={() => {
            setSheetFor('photo');
            setSheetOpen(true);
          }}
        />
      )}
    </View>
  );

  const generateButton = (
    <PrimaryButton
      label={hasCredits ? `Generate · ${style.creditCost} credits` : 'Unlock with Pro'}
      surface="home"
      gradient
      disabled={!canGenerate}
      icon={<SparkleIcon size={15} color={canGenerate ? colors.emberInk : colors.boneDisabled} />}
      accessibilityHint={
        !ready
          ? referenceIsPhoto
            ? 'Loading the template'
            : 'Add your photo first'
          : isCouple && !partner
            ? "Add your partner's photo first"
            : !textReady
            ? issue && issueLabel
              ? `${issue.message}: ${(issueLabel.input.label ?? issueLabel.key).toLowerCase()}`
              : 'Fill in the highlighted fields first'
            : hasCredits
              ? referenceIsPhoto
                ? `Applies ${style.name}`
                : `Applies ${style.name} to your photo`
              : 'Opens PhotoPilot Pro plans and pricing'
      }
      onPress={handleGenerate}
    />
  );

  // A couple template has two photos to place; the editor has no partner slot.
  const editorLink = isCouple ? null : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Edit in editor"
      accessibilityHint={
        ready ? 'Opens the editor with your photo and this style’s prompt' : 'Choose a photo, then open it in the editor'
      }
      onPress={handleEditor}
      style={({ pressed }) => [styles.editorLink, pressed && styles.pressed]}
    >
      <AppText variant="secondary" color={bone(0.72)}>
        Edit in editor
      </AppText>
      <ChevronDisclosureIcon size={12} strokeWidth={1.6} color={bone(0.5)} />
    </Pressable>
  );

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      {hasText ? (
        <>
          <View style={[styles.fill, { paddingTop: insets.top }]}>
            <NavRow title={style.name} onBack={() => navigation.goBack()} />
            <View style={[styles.content, styles.fill, styles.dockedContent]}>{images}</View>
          </View>

          <KeyboardScrim active={keyboardUp} />

          {/* `opened` gives back the home-indicator inset the panel pads for:
              with the keyboard up, the keyboard is the bottom edge. */}
          <KeyboardStickyView offset={{ opened: insets.bottom }} style={styles.panelLayer}>
            <View style={[styles.panel, { paddingBottom: insets.bottom + 10 }]}>
              <ScrollView
                style={tallForm ? { maxHeight: Math.round(windowHeight * 0.42) } : undefined}
                scrollEnabled={tallForm}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                <TemplateTextFields
                  ref={fieldsRef}
                  fields={fields}
                  values={blankValues}
                  onChange={setBlank}
                  onSubmit={() => {
                    if (canGenerate) void handleGenerate();
                  }}
                  editable={!busy}
                  examples={spec?.examples}
                />
              </ScrollView>
              <View style={styles.panelActions}>
                {generateButton}
                {/* Put away while typing: over the keyboard the panel is the
                    field and the button, not three rows. */}
                {keyboardUp ? null : editorLink}
              </View>
            </View>
          </KeyboardStickyView>
        </>
      ) : (
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          <NavRow title={style.name} onBack={() => navigation.goBack()} />
          <View style={styles.content}>{images}</View>
          <View style={styles.actions}>
            {generateButton}
            {editorLink}
          </View>
        </ScrollView>
      )}

      {/* Above the input panel (zIndex 2): on Android a later sibling without
          a zIndex is drawn UNDER it, which hid the two options behind the
          panel on every template with a text field. */}
      <View style={styles.sheetLayer} pointerEvents="box-none">
        <PhotoSourceSheet
          open={sheetOpen}
          onChoosePhotos={() => handlePick(pickImageFromLibrary, 'library')}
          onTakePhoto={() => handlePick(pickImageFromCamera, 'camera')}
          onCancel={closeSheet}
        />
      </View>
    </View>
  );
}

function NavRow({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <View style={styles.nav}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Go back"
        accessibilityHint="Returns to the style"
        onPress={onBack}
        style={({ pressed }) => [styles.back, pressed && styles.pressed]}
      >
        <ChevronBackIcon size={19} />
      </Pressable>
      <AppText variant="creditPill" color={bone(0.85)} accessibilityRole="header" numberOfLines={1}>
        {title}
      </AppText>
      <View style={styles.navSpacer} />
    </View>
  );
}

/** The user's photo, once picked. `fill` shares the space above a docked
 *  text panel equally with the reference, instead of the fixed slot height. */
function PhotoCard({
  uri,
  fill,
  error,
  onRemove,
  onReplace,
  label = 'YOUR PHOTO',
  removeLabel = 'Remove photo',
  compact = false,
}: {
  uri: string;
  fill: boolean;
  error: string | null;
  onRemove: () => void;
  onReplace: () => void;
  /** The tag over the picture: a couple template shows two of these. */
  label?: string;
  removeLabel?: string;
  /** One of two side by side: smaller, with the tag and buttons tucked in. */
  compact?: boolean;
}) {
  return (
    <View style={[styles.photo, fill && styles.fill, compact && styles.photoCompact]}>
      <Image
        source={{ uri }}
        style={StyleSheet.absoluteFill}
        // "User photo framing rule": wherever the user's photo is the main
        // image it is shown whole, never cropped.
        contentFit="contain"
        accessibilityIgnoresInvertColors
      />
      <GlassTag label={label} style={styles.tagTopLeft} />
      <Pressable accessibilityRole="button" accessibilityLabel={removeLabel} onPress={onRemove} style={styles.remove}>
        <View style={styles.removeCircle}>
          <CloseIcon size={12} color={paywall.closeGlyph} />
        </View>
      </Pressable>
      {error ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Replace photo"
          accessibilityHint="Choose a different photo"
          onPress={onReplace}
          style={({ pressed }) => [styles.replace, pressed && styles.pressed]}
        >
          <AppText variant="link" color={colors.bone}>
            Replace
          </AppText>
        </Pressable>
      )}
      {error ? <ErrorBubble message={error} /> : null}
    </View>
  );
}

function ErrorBubble({ message, wide = false }: { message: string; wide?: boolean }) {
  return (
    <View style={[styles.photoError, wide && styles.photoErrorWide]} accessibilityLiveRegion="polite">
      <AppText variant="fine" color={colors.bone} numberOfLines={3}>
        {message}
      </AppText>
    </View>
  );
}

function AddPhotoSlot({
  error,
  onPress,
  fill = false,
  label = 'YOUR PHOTO',
  title = 'Add your photo',
  hint = 'A clear, front-facing photo works best',
  compact = false,
}: {
  error: string | null;
  onPress: () => void;
  fill?: boolean;
  label?: string;
  title?: string;
  hint?: string;
  /** One of two side by side: smaller plus, copy that wraps in half the width. */
  compact?: boolean;
}) {
  const { style: pressStyle, onPressIn, onPressOut } = usePressScale(press.slot);
  return (
    <Animated.View style={[pressStyle, fill && styles.fill]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint="Choose a photo from your library or take one"
        onPress={onPress}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={[styles.slot, fill && styles.slotFill, compact && styles.slotCompact]}
      >
        <AppText variant="slotTag" color={colors.boneSecondary} style={styles.slotLabel}>
          {label}
        </AppText>
        <View style={[styles.plusCircle, compact && styles.plusCircleCompact]}>
          <PlusIcon size={compact ? 20 : 24} strokeWidth={1.8} color={colors.bone} />
        </View>
        <View style={[styles.slotCopy, compact && styles.slotCopyCompact]}>
          <AppText variant="optionTitle" color={colors.bone} style={compact ? styles.centered : undefined}>
            {title}
          </AppText>
          <AppText
            variant="link"
            color={error ? colors.ember : colors.boneSecondary}
            style={styles.slotHint}
            accessibilityLiveRegion="polite"
          >
            {error ?? hint}
          </AppText>
        </View>
      </Pressable>
    </Animated.View>
  );
}

/** Dims everything behind the docked panel while the keyboard is up, in step
 *  with the keyboard's own slide, and takes the tap that puts it away. */
function KeyboardScrim({ active }: { active: boolean }) {
  const { progress } = useReanimatedKeyboardAnimation();
  const fade = useAnimatedStyle(() => ({ opacity: progress.value }));
  return (
    <Animated.View style={[StyleSheet.absoluteFill, styles.scrim, fade]} pointerEvents={active ? 'auto' : 'none'}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={Keyboard.dismiss}
        accessibilityRole="button"
        accessibilityLabel="Dismiss keyboard"
      />
    </Animated.View>
  );
}

function GlassTag({ label, style }: { label: string; style: object }) {
  return (
    <View style={[styles.tag, style]} pointerEvents="none">
      <AppText variant="slotTag" color={bone(0.85)}>
        {label}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.stage },
  nav: {
    height: 52,
    marginTop: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: {
    width: 44,
    height: 44,
    borderRadius: radii.project,
    backgroundColor: colors.buttonDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navSpacer: { width: 44, height: 44 },
  content: { paddingTop: 8, paddingHorizontal: 10, gap: 10 },
  referenceCard: {
    borderRadius: radii.button,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  reference: { height: REFERENCE_HEIGHT },
  /** A couple template shares the screen with two photos side by side. */
  referenceCouple: { height: COUPLE_REFERENCE_HEIGHT },
  pairRow: { flexDirection: 'row', gap: 10 },
  pairCell: { flex: 1 },
  /** No photo slot under it: take the slot's height and the gap too. */
  referenceAlone: { height: REFERENCE_HEIGHT + 10 + SLOT_HEIGHT },
  fill: { flex: 1 },
  /** Images over a docked panel: they take whatever the panel leaves. */
  dockedContent: { paddingBottom: 12 },
  /** Reference over photo, full width, sharing the space above the panel
   *  equally — the same stack as without text, only flexible. */
  stack: { flex: 1, gap: 10 },
  scrim: { backgroundColor: 'rgba(0,0,0,0.62)' },
  panelLayer: { zIndex: 2 },
  /** The photo source sheet and its dimmer, above `panelLayer`. */
  sheetLayer: { ...StyleSheet.absoluteFillObject, zIndex: 3 },
  /** The editor's bottom panel (1e): #151413, 24pt top corners, a hairline
   *  along the top edge. */
  panel: {
    paddingTop: 16,
    paddingHorizontal: 14,
    gap: 12,
    backgroundColor: '#151413',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: white(0.08),
  },
  panelActions: { gap: 2 },
  tag: {
    position: 'absolute',
    paddingVertical: 6,
    paddingHorizontal: 9,
    borderRadius: radii.sm,
    backgroundColor: colors.chipGlass,
  },
  tagTopLeft: { top: 12, left: 12 },
  slot: {
    height: SLOT_HEIGHT,
    borderRadius: radii.button,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.dashedDark,
    backgroundColor: white(0.03),
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  slotFill: { height: '100%' },
  slotCompact: { height: COUPLE_SLOT_HEIGHT, gap: 10 },
  slotLabel: { position: 'absolute', top: 12, left: 12 },
  plusCircle: {
    width: 60,
    height: 60,
    borderRadius: radii.pill,
    backgroundColor: colors.fillDark08,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotCopy: { alignItems: 'center', paddingHorizontal: 16 },
  slotCopyCompact: { paddingHorizontal: 8 },
  centered: { textAlign: 'center' },
  plusCircleCompact: { width: 46, height: 46 },
  slotHint: { marginTop: 4, textAlign: 'center' },
  photoCompact: { height: COUPLE_SLOT_HEIGHT },
  photo: {
    height: SLOT_HEIGHT,
    borderRadius: radii.button,
    overflow: 'hidden',
    backgroundColor: colors.photoBox,
  },
  remove: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeCircle: {
    width: 30,
    height: 30,
    borderRadius: radii.pill,
    backgroundColor: colors.chipGlass,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    alignItems: 'center',
    justifyContent: 'center',
  },
  replace: {
    position: 'absolute',
    left: 12,
    bottom: 12,
    height: 34,
    paddingHorizontal: 13,
    borderRadius: radii.pill,
    backgroundColor: colors.chipGlass,
    borderWidth: 1,
    borderColor: colors.hairlineDark,
    justifyContent: 'center',
  },
  photoError: {
    position: 'absolute',
    right: 12,
    bottom: 12,
    maxWidth: '55%',
    paddingVertical: 8,
    paddingHorizontal: 11,
    borderRadius: radii.card,
    backgroundColor: colors.toastBg,
  },
  photoErrorWide: { left: 12, maxWidth: undefined },
  actions: { paddingTop: 18, paddingHorizontal: 22, paddingBottom: 26, gap: 4 },
  editorLink: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  pressed: { opacity: 0.6 },
  missing: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 },
});
