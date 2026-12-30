// mobile/src/app/routes.ts
//
// Step 25. Eight routes, not nine: ADR-003 §C4 flags the design's own
// custom in-app Picker screen as a gap that was "deferred from M1, never
// picked up; leaves a dangling route and a failing acceptance check" and
// offers deleting the route as one resolution. M1 uses the OS picker
// (sheets/ImportSheet.tsx calls platform/pickImage.ts directly) — nothing
// in this architecture ever needs a PickerScreen route, so it's dropped
// here rather than kept as a dead stub. Root native-stack whose first
// screen is the tab navigator (Home/Projects/Profile), with editor,
// processing, result, error and paywall pushed above it — that's what
// gets "no tab bar in the editor" structurally, not by hiding it.
import type { NavigatorScreenParams } from '@react-navigation/native';
import type { MaskSpec } from '../domain/types';

export type GenerationQuality = 'standard' | 'high';

export type TabParamList = {
  Home: undefined;
  Projects: undefined;
  Profile: undefined;
};

/** The exact inputs of one generate/refine request — carried by both routes
 *  below so a failure can retry without walking back through the editor.
 *  See screens/ProcessingScreen.tsx (Step 27/29) and screens/ErrorScreen.tsx
 *  (Step 33). */
export interface GenerateRequestParams {
  projectId: string;
  sourceVersionId: string;
  prompt: string;
  mask: MaskSpec | null;
  quality: GenerationQuality;
  /** Local uris of the reference photographs attached in the editor. Carried
   *  on the route for the same reason everything else here is: ErrorScreen's
   *  "Try again" re-submits from these params alone, and a retry that
   *  silently dropped the references would produce a different edit. */
  referenceImageUris: string[];
  /** 'couple' when the references are a couple's reference picture then the
   *  partner's photo (domain/templates.ts). 'scene' when the first reference is
   *  the picture being edited (a scene
   *  template — see domain/templates.ts's ReferenceRole). Carried on the
   *  route for the same reason the uris are: a retry must frame the edit
   *  the same way. */
  referenceRole?: 'style' | 'scene' | 'couple';
  /** Set when the request came from a template — Template upload's Generate
   *  or the guided editor's Send (Design/design_handoff_template_upload_flow).
   *  Changes three things downstream: Processing shows the template's own
   *  steps and reference thumbnail, a failure returns to `origin` with the
   *  error inline (not the Error screen), and the version it makes is
   *  tagged so Result can show the template row. */
  template?: GenerationTemplate;
  /** What the new version is called in History, when that should not be
   *  the model-facing `prompt` — a template's prompt says "image 2" where
   *  the user saw "Photo 2". Defaults to `prompt`. */
  label?: string;
}

/** Why a template run was started. `profile` comes from Profile's "Generate
 *  with AI" (Design/design_handoff_profile 4d/4d2): the same upload,
 *  generating and result screens, but the result's primary action is "Set
 *  as profile photo" rather than Save. */
export type TemplatePurpose = 'edit' | 'profile';

export interface GenerationTemplate {
  styleId: string;
  /** Kept on the version as well as the style id, so Result can still name
   *  the template if a later catalogue drops it. */
  name: string;
  origin: 'upload' | 'editor';
  /** Slot 1 plus every reference sent — "TEMPLATE · 2 IMAGES". */
  imageCount: number;
}

export type RootStackParamList = {
  // NavigatorScreenParams, not plain `undefined` — the account avatar
  // (design/components/AccountAvatar.tsx) jumps a signed-in tap straight to
  // the Profile tab via `navigate('Tabs', { screen: 'Profile' })`, which
  // needs this to type-check.
  Tabs: NavigatorScreenParams<TabParamList> | undefined;
  /** `templateStyleId` opens the editor in template mode — idea chips and
   *  the guided prompt (Design/design_handoff_template_upload_flow 1e) — and
   *  is set only from a template: Template upload's "Edit in editor", or
   *  Refine on a template result. Absent, the editor is the ordinary one,
   *  unchanged. */
  Editor: { projectId: string; templateStyleId?: string };
  Processing: GenerateRequestParams;
  Result: { projectId: string };
  Error:
    | (GenerateRequestParams & {
        /** already user-facing — see ai/types.ts's AiFailure.message */
        message: string;
        retryable: boolean;
        /** true only if the server actually charged for this attempt and
         *  did not refund it — see ai/types.ts's AiFailure.creditConsumed.
         *  The real backend never returns this as true in Milestone 2 (no
         *  approved copy exists yet for it — plan/06 §6.4 / §13 decision 5),
         *  so this is always false today; carried so the screen renders
         *  honestly the day that changes rather than silently mislabelling a
         *  charged credit as unused. */
        creditConsumed: boolean;
      })
    | undefined;
  Paywall: undefined;
  /** A style from Home's gallery, pushed rather than presented modally:
   *  Design/design_handoff_home_rn §2 — "the user came from a browse context
   *  and back should feel like back". */
  StyleDetail: { styleId: string };
  /** "Use this style" on StyleDetail: the template's reference over a slot
   *  for the user's own photo, then Generate or Edit in editor.
   *  Design/design_handoff_template_upload_flow. Pushed, same as StyleDetail. */
  TemplateUpload: { styleId: string; purpose?: TemplatePurpose };
  /** "See all" on one of Home's category rows — same "browse context, back
   *  should feel like back" reasoning as StyleDetail, so also pushed. */
  CategoryDetail: { categoryId: string };
  /** The daily check-in and tasks. Modal, per §3. */
  EarnCredits: undefined;
  /** 07 §5.3's confirmation, drawn as Design/design_handoff_profile 4g: a
   *  large sheet over Account (top 120), not an `Alert` — §5.3's point was
   *  that an Alert cannot carry the subscription warning at a readable size,
   *  and this carries it. Above the tabs, so nothing else is tappable. */
  DeleteAccount: undefined;
  /** Profile's gear and its Account row (Design/design_handoff_profile 4e):
   *  name, email, password, sign out, and — far from everything else —
   *  delete. Pushed above the tabs. */
  Account: undefined;
  /** 4c: take, choose, generate or remove the profile photo. A transparent
   *  modal so the sheet covers the tab bar, as drawn. */
  ProfilePhoto: undefined;
  /** 4f: the sign-out confirmation, over Account. */
  SignOutConfirm: undefined;
  /** The Account screen's Name row. */
  EditName: undefined;
  /** A project card's "⋯" on Projects: rename, delete. */
  ProjectOptions: { projectId: string; title: string; coverCardPath: string };
  /** ProjectOptions' Rename. */
  RenameProject: { projectId: string; title: string };
  /** Framing a new profile photo in the circle — move, zoom, turn — before
   *  it is uploaded. Every source comes through it: the camera, the library
   *  and a generated result. `returnTo: 'profile'` pops back to the Profile
   *  tab (from a result, several screens deep); `'back'` just closes it. */
  AvatarCrop: {
    uri: string;
    width?: number;
    height?: number;
    /** The opening frame: 'portrait' starts on the face of a 3:4 result. */
    bias?: 'center' | 'portrait';
    returnTo: 'back' | 'profile';
  };
  /** The chooser card: Apple, Google, or on to the email form. */
  SignIn: undefined;
  /** The email/password form, pushed ABOVE SignIn rather than swapped into
   *  it, so iOS gives the two the native stacked-sheet transition (the
   *  chooser recedes and rounds behind the form) and `goBack` slides the
   *  chooser in again for someone who changes their mind about Apple or
   *  Google. Profile's "Create account" opens it on its own — pushing both
   *  in one tick presented two sheets at once — and its back arrow then
   *  replaces it with SignIn instead. */
  SignInEmail: { mode?: 'signIn' | 'signUp' } | undefined;
  /** Opened by a password-reset email's link (App.tsx), not from the
   *  chooser — so it is its own card, with nothing stacked underneath. */
  SetNewPassword: { mode?: 'reset' | 'change' } | undefined;
};
