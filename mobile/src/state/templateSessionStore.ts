// mobile/src/state/templateSessionStore.ts
//
// One run through a template: Template upload -> (Editor) -> Generating ->
// Result, per Design/design_handoff_template_upload_flow. Ephemeral, never
// persisted, and owned by the Template upload screen — it begins the
// session when it mounts and ends it when it is popped (backing out of that
// screen "discards the picked photo").
//
// Shared rather than screen state because three screens have to agree on
// it. The editor can replace Photo 1, and coming back to Template upload has
// to show THAT photo ("Editor back -> Template upload (ready), photo
// retained"). A generation that fails returns to whichever screen started
// it, with the error shown inline there instead of on the Error screen. And
// Result's "Try again" re-runs the exact request that made the version on
// screen.
import { create } from 'zustand';
import type { GenerateRequestParams, TemplatePurpose } from '../app/routes';
import type { PickedImage } from '../platform/pickImage';
import type { BlankValues } from '../domain/templates';

export interface TemplatePhoto extends PickedImage {
  origin: 'library' | 'camera' | 'recent';
}

export type TemplateOrigin = 'upload' | 'editor';

interface TemplateSessionState {
  styleId: string | null;
  /** 'profile' when Profile's "Generate with AI" started this run: Result
   *  offers "Set as profile photo" in place of Save
   *  (Design/design_handoff_profile 4d2). */
  purpose: TemplatePurpose;
  photo: TemplatePhoto | null;
  /** The second person's photo, for a couple template (the sentence's
   *  `partner` image). Never set for any other template. */
  partner: TemplatePhoto | null;
  /** What was typed into the template sentence's blanks, by key — on the
   *  upload screen or in the editor, whichever was last. A key that is
   *  absent reads as the blank's default (domain/templates.ts
   *  `blankValue`). */
  blanks: BlankValues;
  /** The project made from `photo`, once Generate or Edit in editor needed
   *  one. Keyed by uri, so a replaced photo can never reuse the old
   *  photo's project. */
  project: { uri: string; projectId: string } | null;
  /** Set by ProcessingScreen when a template generation fails; read and
   *  cleared by the screen it returned to. */
  generationError: { origin: TemplateOrigin; message: string } | null;
  /** The request behind the most recent template result, for Try again. */
  lastResult: { versionId: string; request: GenerateRequestParams } | null;

  begin(styleId: string, purpose?: TemplatePurpose): void;
  end(styleId: string): void;
  setPhoto(photo: TemplatePhoto | null): void;
  setPartner(partner: TemplatePhoto | null): void;
  setBlank(key: string, value: string): void;
  setBlanks(blanks: BlankValues): void;
  setProject(uri: string, projectId: string): void;
  setGenerationError(error: TemplateSessionState['generationError']): void;
  setLastResult(result: TemplateSessionState['lastResult']): void;
}

const initial = {
  styleId: null,
  purpose: 'edit' as TemplatePurpose,
  photo: null,
  partner: null,
  blanks: {},
  project: null,
  generationError: null,
  lastResult: null,
};

export const useTemplateSessionStore = create<TemplateSessionState>((set, get) => ({
  ...initial,

  begin(styleId, purpose = 'edit') {
    // Re-entering the SAME template's upload screen (Result's "Use another
    // photo" pops back to it) keeps nothing but the style and why it was
    // opened: the point of that button is a fresh photo.
    set({ ...initial, styleId, purpose });
  },

  end(styleId) {
    if (get().styleId === styleId) set({ ...initial });
  },

  setPhoto(photo) {
    const { project } = get();
    set({ photo, project: photo && project?.uri === photo.uri ? project : null });
  },

  setPartner(partner) {
    set({ partner });
  },

  setBlank(key, value) {
    // Emptied is the same as never typed: the blank's default applies, here
    // and in the editor.
    const blanks = { ...get().blanks };
    if (value.length > 0) blanks[key] = value;
    else delete blanks[key];
    set({ blanks });
  },

  setBlanks(blanks) {
    set({ blanks });
  },

  setProject(uri, projectId) {
    set({ project: { uri, projectId } });
  },

  setGenerationError(generationError) {
    set({ generationError });
  },

  setLastResult(lastResult) {
    set({ lastResult });
  },
}));

/** The session's typed blanks, if the session is for `styleId` — what the
 *  editor opens a template with. */
export function templateSessionBlanks(styleId: string | undefined): BlankValues {
  const { styleId: current, blanks } = useTemplateSessionStore.getState();
  return styleId && current === styleId ? blanks : {};
}
