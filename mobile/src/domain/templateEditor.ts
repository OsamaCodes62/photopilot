// mobile/src/domain/templateEditor.ts
//
// The guided editor's state (Design/design_handoff_template_upload_flow
// 1e-1m, 1g), as a pure reducer so every rule the handoff states can be
// tested without mounting the editor. EditorScreen owns one of these only
// when it was opened from a template; the ordinary editor never sees it.
//
// Two modes. GUIDED: the template's sentence is fixed text with image tags
// and editable blanks, and idea chips swap the sentence. FULL (after "Edit
// as text", one-way): plain text in which every image is a numbered
// "@Photo N" mention. Both resolve images through the same slot map
// (domain/templates.ts's numbering rule): slot 1 the user's photo, slot 2
// the reference, 3+ extras. A slot is present-and-null when the user
// removed its image — the tag becomes "Upload image", and Send waits until
// it is filled or (full mode) its mention is deleted.
import {
  FIRST_EXTRA_SLOT,
  MAX_ATTACHMENTS,
  PHOTO_SLOT,
  REFERENCE_SLOT,
  applyAtomicMentions,
  composeText,
  findMentions,
  slotsUsedBy,
} from './templates';
import { inputsReady } from './templateInputs';
import type { BlankValues, SlotImage, TemplateIdea, TemplateSpec } from './templates';

export interface Attachment extends SlotImage {
  /** Smaller image for the stack, tray and tags, when there is one. */
  thumbUri?: string;
}

export type SlotState = Record<number, Attachment | null>;

export interface PickRequest {
  /** The slot the picked image goes into. */
  slot: number;
  /** An extra added with the + tile, rather than a tag being filled. */
  extra: boolean;
  /** Slots still to fill after this one — the two-step picker (1l). */
  queue: number[];
  /** 1-based position in a multi-step sequence, and its length; 1 of 1 for
   *  a single pick. */
  step: number;
  steps: number;
}

export interface TemplateEditorState {
  ideaIndex: number;
  blanks: BlankValues;
  slots: SlotState;
  /** Extra slot numbers, in attach order. */
  extras: number[];
  mode: 'guided' | 'full';
  fullText: string;
  /** Blanks or text changed — backing out asks before discarding. */
  dirty: boolean;
  trayOpen: boolean;
  pick: PickRequest | null;
}

export type TemplateEditorAction =
  | { type: 'selectIdea'; index: number }
  | { type: 'setBlank'; key: string; value: string }
  | { type: 'removeSlot'; slot: number }
  | { type: 'requestFill'; slot: number }
  | { type: 'requestExtra' }
  | { type: 'fillSlot'; slot: number; attachment: Attachment }
  | { type: 'cancelPick' }
  | { type: 'toggleTray' }
  | { type: 'convertToFull' }
  | { type: 'setFullText'; text: string };

export function initialTemplateEditorState(photo: Attachment | null, reference: Attachment | null): TemplateEditorState {
  const slots: SlotState = { [PHOTO_SLOT]: photo };
  // No key at all for a style without a reference: there is nothing to
  // "remove", and a mention of it could never be filled.
  if (reference) slots[REFERENCE_SLOT] = reference;
  return {
    ideaIndex: 0,
    blanks: {},
    slots,
    extras: [],
    mode: 'guided',
    fullText: '',
    dirty: false,
    trayOpen: false,
    pick: null,
  };
}

/** The ordinary editor's state: full-text from the start, Photo 1 only. */
export function initialFreeEditorState(photo: Attachment): TemplateEditorState {
  return { ...initialTemplateEditorState(photo, null), mode: 'full' };
}

export function currentIdea(spec: TemplateSpec, state: TemplateEditorState): TemplateIdea {
  return spec.ideas[state.ideaIndex] ?? spec.ideas[0];
}

/** Slots the current prompt is about, in stack order: the sentence's images
 *  (guided) or every known slot (full), then the extras. Includes empty
 *  ones — see `stackSlots` for the filled subset. */
function referencedSlots(spec: TemplateSpec, state: TemplateEditorState): number[] {
  if (state.mode === 'full') {
    return Object.keys(state.slots)
      .map(Number)
      .sort((a, b) => a - b);
  }
  const used = slotsUsedBy(currentIdea(spec, state).segments).filter((slot) => slot in state.slots);
  // Photo 1 first in the stack, whatever order the sentence names them in.
  used.sort((a, b) => a - b);
  return [...used, ...state.extras];
}

/** The attachment stack (1e): every image the current prompt uses that is
 *  actually there. "The stack updates to the images the new sentence uses
 *  (extras always stay)." */
export function stackSlots(spec: TemplateSpec, state: TemplateEditorState): number[] {
  return referencedSlots(spec, state).filter((slot) => state.slots[slot]);
}

/** Images the prompt needs and doesn't have, Photo 1 first, then the rest
 *  in prompt order (1l's order rule). */
export function missingSlots(spec: TemplateSpec, state: TemplateEditorState): number[] {
  if (state.mode === 'full') {
    const out: number[] = [];
    for (const m of findMentions(state.fullText)) {
      if (m.slot in state.slots && !state.slots[m.slot] && !out.includes(m.slot)) out.push(m.slot);
    }
    if (!state.slots[PHOTO_SLOT] && !out.includes(PHOTO_SLOT)) out.push(PHOTO_SLOT);
    return out.sort((a, b) => (a === PHOTO_SLOT ? -1 : b === PHOTO_SLOT ? 1 : 0));
  }
  const used = slotsUsedBy(currentIdea(spec, state).segments).filter((slot) => slot in state.slots);
  const missing = used.filter((slot) => !state.slots[slot]);
  // Photo 1 is the image being edited, so it is always needed.
  if (!state.slots[PHOTO_SLOT] && !missing.includes(PHOTO_SLOT)) missing.unshift(PHOTO_SLOT);
  return missing.sort((a, b) => (a === PHOTO_SLOT ? -1 : b === PHOTO_SLOT ? 1 : 0));
}

/** Send is enabled only when every blank is non-empty and every image tag
 *  has an image (guided), or the text is non-empty and every mention is
 *  filled (full). Either way, Photo 1 has to be there. */
export function canSend(spec: TemplateSpec, state: TemplateEditorState): boolean {
  if (missingSlots(spec, state).length > 0) return false;
  if (state.mode === 'full') return state.fullText.trim().length > 0;
  return inputsReady(currentIdea(spec, state).segments, state.blanks, spec.inputs);
}

/** The slots a send resolves against. Guided sends only what the stack
 *  shows — a reference the current sentence does not use is not sent as a
 *  silent extra. Full mode sends every attached slot (rule 8). */
export function sendSlots(spec: TemplateSpec, state: TemplateEditorState): SlotState {
  const out: SlotState = {};
  for (const slot of referencedSlots(spec, state)) out[slot] = state.slots[slot] ?? null;
  return out;
}

/** The text a send serialises: the guided sentence composed, or the full
 *  text as typed. */
export function promptText(spec: TemplateSpec, state: TemplateEditorState): string {
  return state.mode === 'full' ? state.fullText : composeText(currentIdea(spec, state).segments, state.blanks, spec.inputs);
}

/** Guided mode keeps the friendly "Photo 1 / Reference / Image 3" labels;
 *  full mode names every slot the way its mention does, so thumbnails and
 *  mentions match 1:1 (rule 3). */
export function slotLabel(state: TemplateEditorState, slot: number): string {
  if (state.mode === 'full' || slot === PHOTO_SLOT) return `Photo ${slot}`;
  if (slot === REFERENCE_SLOT && !state.extras.includes(slot)) return 'Reference';
  return `Image ${slot}`;
}

export function attachedCount(state: TemplateEditorState): number {
  return Object.values(state.slots).filter(Boolean).length;
}

/** Extras are a full-mode thing: in guided mode the template's sentence says
 *  how many images the edit uses, and an image it never mentions would only
 *  be sent as a silent extra. "Edit as text" is what lifts this. */
export function canAddExtra(state: TemplateEditorState): boolean {
  return state.mode === 'full' && attachedCount(state) < MAX_ATTACHMENTS;
}

/** What the + tile does, or null when it is not shown.
 *
 *  Guided: the template decides the images, so + never adds one of the
 *  user's own. It appears only while one of the SENTENCE'S images is missing
 *  (removed from the tray), and asks for that one — the same as tapping its
 *  tag — so the user can put back exactly as many as the sentence has.
 *  Full: + adds an extra, up to `MAX_ATTACHMENTS`, and stays visible but
 *  disabled at the cap. */
export type AddTile = { kind: 'fill'; slot: number } | { kind: 'extra'; enabled: boolean } | null;

export function addTile(spec: TemplateSpec, state: TemplateEditorState): AddTile {
  if (state.mode === 'guided') {
    const missing = missingSlots(spec, state);
    return missing.length > 0 ? { kind: 'fill', slot: missing[0] } : null;
  }
  return { kind: 'extra', enabled: canAddExtra(state) };
}

/** Extras follow the reference when there is one (slot 3 on), and start
 *  at slot 2 when there is not — the ordinary editor, or a template with no
 *  reference image. Numbers are never reused: a removed slot keeps its key. */
function nextExtraSlot(state: TemplateEditorState): number {
  const used = Object.keys(state.slots).map(Number);
  const floor = REFERENCE_SLOT in state.slots ? FIRST_EXTRA_SLOT - 1 : PHOTO_SLOT;
  return Math.max(floor, ...used) + 1;
}

export function templateEditorReducer(
  spec: TemplateSpec,
  state: TemplateEditorState,
  action: TemplateEditorAction
): TemplateEditorState {
  switch (action.type) {
    case 'selectIdea': {
      if (state.mode === 'full' || action.index === state.ideaIndex) return state;
      if (!spec.ideas[action.index]) return state;
      // Blanks keep their values per key; removed images stay removed.
      return { ...state, ideaIndex: action.index, pick: null };
    }
    case 'setBlank':
      return { ...state, blanks: { ...state.blanks, [action.key]: action.value }, dirty: true };
    case 'removeSlot': {
      if (!(action.slot in state.slots)) return state;
      const next = { ...state, slots: { ...state.slots, [action.slot]: null } };
      // "Closes automatically when the last image is removed."
      return { ...next, trayOpen: next.trayOpen && stackSlots(spec, next).length > 0 };
    }
    case 'requestFill': {
      const missing = missingSlots(spec, state);
      if (!missing.includes(action.slot)) {
        return { ...state, pick: { slot: action.slot, extra: false, queue: [], step: 1, steps: 1 } };
      }
      // Several images missing: whichever tag was tapped, the sequence
      // starts with Photo 1 and continues in prompt order (1l).
      if (missing.length > 1) {
        return {
          ...state,
          pick: { slot: missing[0], extra: false, queue: missing.slice(1), step: 1, steps: missing.length },
        };
      }
      return { ...state, pick: { slot: action.slot, extra: false, queue: [], step: 1, steps: 1 } };
    }
    case 'requestExtra': {
      if (!canAddExtra(state)) return state;
      return { ...state, pick: { slot: nextExtraSlot(state), extra: true, queue: [], step: 1, steps: 1 } };
    }
    case 'fillSlot': {
      const isNewExtra = !(action.slot in state.slots) && action.slot !== PHOTO_SLOT;
      const slots = { ...state.slots, [action.slot]: action.attachment };
      const extras = isNewExtra ? [...state.extras, action.slot] : state.extras;
      const pick = state.pick;
      // The picked image fills the same tag and rejoins the stack; a
      // sequence goes straight on to its next slot.
      const nextPick =
        pick && pick.slot === action.slot && pick.queue.length > 0
          ? { slot: pick.queue[0], extra: false, queue: pick.queue.slice(1), step: pick.step + 1, steps: pick.steps }
          : null;
      return { ...state, slots, extras, pick: nextPick };
    }
    case 'cancelPick':
      // Cancel at any step stops the sequence; whatever was filled stays.
      return { ...state, pick: null };
    case 'toggleTray':
      return { ...state, trayOpen: !state.trayOpen && stackSlots(spec, state).length > 0 };
    case 'convertToFull': {
      if (state.mode === 'full') return state;
      const fullText = composeText(currentIdea(spec, state).segments, state.blanks, spec.inputs);
      // What the guided stack showed is what full mode starts with: a
      // reference the current sentence never used is dropped from the slot
      // map rather than carried along as an unmentioned extra.
      const keep = new Set(referencedSlots(spec, state));
      const slots: SlotState = {};
      for (const [key, value] of Object.entries(state.slots)) {
        if (keep.has(Number(key))) slots[Number(key)] = value;
      }
      return { ...state, mode: 'full', fullText, slots, trayOpen: false, pick: null };
    }
    case 'setFullText': {
      if (state.mode !== 'full') return state;
      const fullText = applyAtomicMentions(state.fullText, action.text);
      return { ...state, fullText, dirty: true };
    }
  }
}

/** Title, subtitle and step label for the picker sheet (1j, 1l, + tile). */
export function pickCopy(
  spec: TemplateSpec,
  state: TemplateEditorState,
  pick: PickRequest
): { title: string; subtitle: string; stepLabel: string | null } {
  if (pick.extra) {
    // Full mode only — see `canAddExtra`.
    return {
      title: 'Add another image',
      subtitle: `Attached as Photo ${pick.slot}. Mention it in your prompt as @Photo ${pick.slot}.`,
      stepLabel: null,
    };
  }
  const { copy } = spec;
  const stepLabel =
    pick.steps > 1 ? (pick.step === 1 ? `STEP 1 OF ${pick.steps} · BOTH IMAGES NEEDED` : `STEP ${pick.step} OF ${pick.steps}`) : null;
  if (pick.slot === PHOTO_SLOT) {
    return { title: copy.photoTitle, subtitle: pick.steps > 1 ? copy.bothSub : copy.photoSub, stepLabel };
  }
  if (pick.slot === REFERENCE_SLOT && !state.extras.includes(pick.slot)) {
    return { title: copy.refTitle, subtitle: copy.refSub, stepLabel };
  }
  return {
    title: `Choose Photo ${pick.slot}`,
    subtitle: `Replaces Photo ${pick.slot} you removed.`,
    stepLabel,
  };
}
