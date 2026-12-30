// mobile/src/domain/templateInputs.ts
//
// What a template asks the person for, beyond their photo. Pure — no I/O, no
// React (ADR-003 C1).
//
// A template's sentence (domain/templates.ts) has always had `blank`
// segments: one single-line text field each, "required" only when it had no
// default, and an empty field with a default sent that default. A template
// can now also declare `inputs`, which say more about a field by its `key`:
//
//   text    — single line (or multiline), its own length limit, optional
//             hashtag / case transform, required or optional.
//   list    — several short items (hobbies, tags), `min`..`max` of them, each
//             at most `itemMaxLength`, with tappable `suggestions`.
//   choice  — one of a fixed set of options.
//
// and the sentence two new segments: `list` (the joined items, inline) and
// `optional` (a fragment of the sentence that is only there when its input
// has a value).
//
// Everything is still a string in `BlankValues` (the session and editor
// state is `Record<string, string>`): a list is its items joined by
// `LIST_SEPARATOR`, so the screens' state, history and reducers did not need
// to learn a second value type.
//
// REQUIRED / DEFAULT / EMPTY, for a field that declares an input:
//   required, no default  -> Generate stays off until it has a value
//   optional, default     -> an empty field sends the default
//   optional, no default  -> an empty field is left out of the prompt
// A blank with NO declared input keeps its original rules exactly.
import type { TemplateSegment, TemplateSpec } from './templates';

/** Items of a list value are separated by this (a newline cannot be typed
 *  into a single-line item). */
export const LIST_SEPARATOR = '\n';
export const DEFAULT_TEXT_MAX = 80;
export const DEFAULT_ITEM_MAX = 40;
/** The server rejects a longer prompt (backend app/schemas.py `prompt`). */
export const MAX_PROMPT_LENGTH = 5000;
/** What builds without 'longprompt@1' could always send. A template whose worst
 *  case goes past this (less the margin) declares that capability, which hides
 *  it from those builds. */
export const LEGACY_PROMPT_LENGTH = 1000;

/** What this build of the app can render. A published template lists the ones
 *  it needs in `requires`; an app that lacks one hides that template only. */
export const TEMPLATE_CAPABILITIES = ['blank@1', 'list@1', 'optional@1', 'choice@1', 'hashtag@1', 'longprompt@1', 'partner@1'] as const;
export type TemplateCapability = (typeof TEMPLATE_CAPABILITIES)[number];

export type TextTransform = 'none' | 'hashtag' | 'lowercase' | 'uppercase';
export type ListJoin = ', ' | ' ' | ' and ';

export interface TextInput {
  kind: 'text';
  key: string;
  label?: string;
  placeholder?: string;
  /** Sent when the field is left empty. Absent: an optional field is omitted. */
  default?: string;
  required: boolean;
  /** 1..DEFAULT_TEXT_MAX; default DEFAULT_TEXT_MAX. */
  maxLength?: number;
  multiline?: boolean;
  examples?: string[];
  transform?: TextTransform;
}

export interface ListInput {
  kind: 'list';
  key: string;
  label?: string;
  /** "hobby" — names one item in the add field and error messages. */
  itemLabel?: string;
  placeholder?: string;
  required: boolean;
  /** Fewest items once any are given (and when required). Default 1. */
  min?: number;
  max: number;
  /** Default DEFAULT_ITEM_MAX. */
  itemMaxLength?: number;
  itemTransform?: TextTransform;
  suggestions?: string[];
  /** How the items read in the prompt. Default ', '. */
  join?: ListJoin;
}

export interface ChoiceInput {
  kind: 'choice';
  key: string;
  label?: string;
  options: { value: string; label: string }[];
  default?: string;
  required: boolean;
}

export type TemplateInput = TextInput | ListInput | ChoiceInput;

type BlankSegment = Extract<TemplateSegment, { kind: 'blank' }>;
type ListSegment = Extract<TemplateSegment, { kind: 'list' }>;
type Values = Record<string, string>;

// ---------------------------------------------------------------- helpers

const HASHTAG_JUNK = /[\s#.,;:!?'"()[\]{}<>@$%^&*+=|\\/~`-]+/g;

/** "Summer Fun!" -> "#SummerFun". Empty when nothing usable is left. */
export function normalizeHashtag(raw: string): string {
  const word = raw.replace(HASHTAG_JUNK, '');
  return word.length > 0 ? `#${word}` : '';
}

export function applyTransform(transform: TextTransform | undefined, value: string): string {
  switch (transform) {
    case 'hashtag':
      return normalizeHashtag(value);
    case 'lowercase':
      return value.toLowerCase();
    case 'uppercase':
      return value.toUpperCase();
    default:
      return value;
  }
}

/** "your banner text" -> "BANNER TEXT". */
export function labelFromPlaceholder(placeholder: string): string {
  return placeholder.replace(/^(your|an?|the)\s+/i, '').toUpperCase();
}

export function inputFor(inputs: TemplateInput[] | undefined, key: string): TemplateInput | undefined {
  return inputs?.find((i) => i.key === key);
}

/** The items of a list value as typed — empty ones kept, so a person can type
 *  "tennis," and carry on. */
export function rawItems(raw: string): string[] {
  return raw.length === 0 ? [] : raw.split(LIST_SEPARATOR);
}

export function joinItems(items: string[]): string {
  return items.join(LIST_SEPARATOR);
}

/** A list value, cleaned for sending: trimmed, transformed, cut to the item
 *  limit, empties and repeats (ignoring case) dropped, capped at `max`. */
export function cleanList(raw: string, input: ListInput): string[] {
  const itemMax = input.itemMaxLength ?? DEFAULT_ITEM_MAX;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawItems(raw)) {
    const value = applyTransform(input.itemTransform, item.trim()).slice(0, itemMax);
    const id = value.toLowerCase();
    if (value.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push(value);
    if (out.length >= input.max) break;
  }
  return out;
}

function validChoice(input: ChoiceInput, raw: string): string | null {
  return input.options.some((o) => o.value === raw) ? raw : null;
}

/** The text a key contributes to the prompt, or '' for "leave it out".
 *  `fallbackDefault` is a blank segment's own `defaultValue`, which still
 *  applies when no input declares a default. */
export function resolveValue(
  key: string,
  values: Values,
  inputs: TemplateInput[] | undefined,
  fallbackDefault = ''
): string {
  const raw = values[key] ?? '';
  const input = inputFor(inputs, key);
  if (!input) return raw.trim() || fallbackDefault;
  switch (input.kind) {
    case 'text': {
      const max = input.maxLength ?? DEFAULT_TEXT_MAX;
      const typed = applyTransform(input.transform, raw.trim()).slice(0, max);
      return typed || (input.default ?? fallbackDefault);
    }
    case 'list':
      return cleanList(raw, input).join(input.join ?? ', ');
    case 'choice':
      return validChoice(input, raw) ?? input.default ?? '';
  }
}

/** Why a declared input blocks Generate, or null when it does not. */
export function inputIssue(input: TemplateInput, raw: string): string | null {
  switch (input.kind) {
    case 'text': {
      const typed = raw.trim();
      if (typed.length === 0) return input.required && input.default === undefined ? 'Required' : null;
      if (input.transform === 'hashtag' && normalizeHashtag(typed) === '') return 'Not a valid hashtag';
      return null;
    }
    case 'list': {
      const count = cleanList(raw, input).length;
      const min = Math.max(1, input.min ?? 1);
      if (count === 0) return input.required ? `Add at least ${min}` : null;
      return count < min ? `Add at least ${min}` : null;
    }
    case 'choice':
      return validChoice(input, raw) !== null || input.default !== undefined
        ? null
        : input.required
          ? 'Choose one'
          : null;
  }
}

// ------------------------------------------------------------------ fields

/** One thing the screen asks for: a declared input, or a blank with no
 *  declared input described the way it always was. */
export interface TemplateField {
  key: string;
  input: TemplateInput;
  /** No declared input — the original blank rules apply. */
  legacy: boolean;
}

function legacyInput(blank: BlankSegment): TextInput {
  return {
    kind: 'text',
    key: blank.key,
    label: labelFromPlaceholder(blank.placeholder),
    placeholder: blank.placeholder,
    default: blank.defaultValue.length > 0 ? blank.defaultValue : undefined,
    required: blank.defaultValue.length === 0,
    maxLength: DEFAULT_TEXT_MAX,
  };
}

function listFallback(segment: ListSegment, inputs: TemplateInput[] | undefined): ListInput {
  const declared = inputFor(inputs, segment.key);
  if (declared?.kind === 'list') return declared;
  // A `list` segment with no declared list: a loose, optional list.
  return { kind: 'list', key: segment.key, label: labelFromPlaceholder(segment.placeholder), required: false, max: 8 };
}

/** Every blank / list segment in sentence order, optional fragments looked
 *  into, a repeated key once. */
export function leafSegments(segments: TemplateSegment[]): (BlankSegment | ListSegment)[] {
  const out: (BlankSegment | ListSegment)[] = [];
  const walk = (list: TemplateSegment[]) => {
    for (const s of list) {
      if (s.kind === 'blank' || s.kind === 'list') out.push(s);
      else if (s.kind === 'optional') walk(s.segments);
    }
  };
  walk(segments);
  return out;
}

/** The fields to draw and check, in sentence order. A declared input that no
 *  segment uses comes last. */
export function fieldsOf(segments: TemplateSegment[], inputs?: TemplateInput[]): TemplateField[] {
  const out: TemplateField[] = [];
  const seen = new Set<string>();
  for (const s of leafSegments(segments)) {
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    const declared = inputFor(inputs, s.key);
    if (s.kind === 'list') {
      out.push({ key: s.key, input: listFallback(s, inputs), legacy: false });
    } else if (declared) {
      out.push({ key: s.key, input: declared, legacy: false });
    } else {
      out.push({ key: s.key, input: legacyInput(s), legacy: true });
    }
  }
  for (const i of inputs ?? []) {
    if (!seen.has(i.key)) out.push({ key: i.key, input: i, legacy: false });
  }
  return out;
}

/** What a send uses for each field: the typed text, or the default for a text
 *  field left empty. Lists and choices are passed through as typed. */
export function effectiveValues(fields: TemplateField[], values: Values): Values {
  const out: Values = { ...values };
  for (const f of fields) {
    const raw = values[f.key] ?? '';
    if (f.input.kind === 'text') {
      const typed = raw.trim();
      out[f.key] = typed.length > 0 ? typed : f.input.default ?? '';
    } else {
      out[f.key] = raw;
    }
  }
  return out;
}

/** Whether every field has what it needs. A blank with no declared input is
 *  judged exactly as before: its value, or its default, is not empty. */
export function inputsReady(
  segments: TemplateSegment[],
  values: Values,
  inputs?: TemplateInput[]
): boolean {
  const blanks = new Map<string, BlankSegment>();
  for (const s of leafSegments(segments)) if (s.kind === 'blank') blanks.set(s.key, s);
  return fieldsOf(segments, inputs).every((f) => {
    if (f.legacy) {
      const blank = blanks.get(f.key) as BlankSegment;
      return (values[blank.key] ?? blank.defaultValue).trim().length > 0;
    }
    return inputIssue(f.input, values[f.key] ?? '') === null;
  });
}

/** The first reason Generate is off, in sentence order, for the screen to say
 *  out loud; null when ready. */
export function firstIssue(
  segments: TemplateSegment[],
  values: Values,
  inputs?: TemplateInput[]
): { key: string; message: string } | null {
  for (const f of fieldsOf(segments, inputs)) {
    if (f.legacy) {
      const blank = leafSegments(segments).find((s) => s.kind === 'blank' && s.key === f.key) as BlankSegment;
      if ((values[blank.key] ?? blank.defaultValue).trim().length === 0) return { key: f.key, message: 'Required' };
      continue;
    }
    const message = inputIssue(f.input, values[f.key] ?? '');
    if (message) return { key: f.key, message };
  }
  return null;
}

// ----------------------------------------------------------- authoring checks

/** What a spec needs from the app, derived from how it is written. Pass
 *  `compose` to include 'longprompt@1' (it needs the worst-case sentence). */
export function capabilitiesUsedBy(
  spec: TemplateSpec,
  compose?: (segments: TemplateSegment[], values: Values, inputs?: TemplateInput[]) => string
): TemplateCapability[] {
  const used = new Set<TemplateCapability>(['blank@1']);
  const walk = (list: TemplateSegment[]) => {
    for (const s of list) {
      if (s.kind === 'image' && s.role === 'partner') used.add('partner@1');
      if (s.kind === 'list') used.add('list@1');
      if (s.kind === 'optional') {
        used.add('optional@1');
        walk(s.segments);
      }
    }
  };
  for (const idea of spec.ideas) walk(idea.segments);
  for (const i of spec.inputs ?? []) {
    if (i.kind === 'choice') used.add('choice@1');
    if (i.kind === 'list') {
      used.add('list@1');
      if (i.itemTransform === 'hashtag') used.add('hashtag@1');
    }
    if (i.kind === 'text' && i.transform === 'hashtag') used.add('hashtag@1');
  }
  if (compose && worstCasePromptLength(spec, compose) > LEGACY_PROMPT_LENGTH - 50) used.add('longprompt@1');
  return [...used];
}

/** Capabilities in `requires` this build does not have. */
export function missingCapabilities(requires: readonly string[] | undefined): string[] {
  return (requires ?? []).filter((r) => !(TEMPLATE_CAPABILITIES as readonly string[]).includes(r));
}

/** The longest prompt this spec can produce: every input at its limit, every
 *  optional fragment present, every image as its `@Photo N` mention. An upper
 *  bound — the wire form ("image 1") is shorter. */
export function worstCasePromptLength(spec: TemplateSpec, compose: (segments: TemplateSegment[], values: Values, inputs?: TemplateInput[]) => string): number {
  let worst = 0;
  for (const idea of spec.ideas) {
    const values: Values = {};
    for (const f of fieldsOf(idea.segments, spec.inputs)) {
      const input = f.input;
      if (input.kind === 'text') {
        values[f.key] = 'x'.repeat(input.maxLength ?? DEFAULT_TEXT_MAX);
      } else if (input.kind === 'list') {
        const itemMax = input.itemMaxLength ?? DEFAULT_ITEM_MAX;
        // Distinct items, or `cleanList` would collapse them.
        const items = Array.from({ length: input.max }, (_, n) => `${n}`.padEnd(itemMax, 'x').slice(0, itemMax));
        values[f.key] = joinItems(items);
      } else {
        const longest = input.options.reduce((a, o) => (o.value.length > a.length ? o.value : a), '');
        values[f.key] = longest;
      }
    }
    worst = Math.max(worst, compose(idea.segments, values, spec.inputs).length);
  }
  return worst;
}

/** Everything wrong with a spec, for the publish script to refuse on. Empty
 *  means publishable. */
export function validateTemplateSpec(
  spec: TemplateSpec,
  compose: (segments: TemplateSegment[], values: Values, inputs?: TemplateInput[]) => string,
  requires?: readonly string[]
): string[] {
  const problems: string[] = [];
  const inputs = spec.inputs ?? [];
  const keys = new Set<string>();
  for (const i of inputs) {
    if (!i.key) problems.push('an input has no key');
    if (keys.has(i.key)) problems.push(`duplicate input key "${i.key}"`);
    keys.add(i.key);
    if (i.kind === 'text') {
      const max = i.maxLength ?? DEFAULT_TEXT_MAX;
      if (!Number.isInteger(max) || max < 1 || max > DEFAULT_TEXT_MAX) problems.push(`"${i.key}": maxLength must be 1..${DEFAULT_TEXT_MAX}`);
      if (i.required && i.default !== undefined) problems.push(`"${i.key}": a required text input cannot have a default`);
      if (i.default !== undefined && i.default.length > max) problems.push(`"${i.key}": default is longer than maxLength`);
    } else if (i.kind === 'list') {
      const min = i.min ?? 1;
      if (!Number.isInteger(i.max) || i.max < 1) problems.push(`"${i.key}": max must be at least 1`);
      if (min < 1 || min > i.max) problems.push(`"${i.key}": min must be 1..max`);
      const itemMax = i.itemMaxLength ?? DEFAULT_ITEM_MAX;
      if (!Number.isInteger(itemMax) || itemMax < 1) problems.push(`"${i.key}": itemMaxLength must be at least 1`);
    } else {
      if (i.options.length < 2) problems.push(`"${i.key}": a choice needs at least two options`);
      const values = i.options.map((o) => o.value);
      if (new Set(values).size !== values.length) problems.push(`"${i.key}": duplicate option values`);
      if (i.default !== undefined && !values.includes(i.default)) problems.push(`"${i.key}": default is not one of the options`);
    }
  }
  const used = new Set<string>();
  spec.ideas.forEach((idea, n) => {
    const here = `idea ${n + 1}`;
    for (const s of leafSegments(idea.segments)) {
      used.add(s.key);
      const declared = inputFor(inputs, s.key);
      if (s.kind === 'list' && declared && declared.kind !== 'list') problems.push(`${here}: "${s.key}" is a list segment but a ${declared.kind} input`);
      if (s.kind === 'blank' && declared?.kind === 'list') problems.push(`${here}: "${s.key}" is a blank but a list input`);
    }
    const gate = (list: TemplateSegment[]) => {
      for (const s of list) {
        if (s.kind !== 'optional') continue;
        if (!inputFor(inputs, s.key)) problems.push(`${here}: optional fragment is gated on "${s.key}", which no input declares`);
        // Published data is untrusted: check at runtime what the type forbids.
        for (const child of s.segments as { kind: string }[]) {
          if (child.kind === 'image' || child.kind === 'optional') problems.push(`${here}: an optional fragment may hold only text, blanks and lists`);
        }
      }
    };
    gate(idea.segments);
  });
  for (const i of inputs) if (!used.has(i.key)) problems.push(`input "${i.key}" is not used by any idea's sentence`);
  const needed = capabilitiesUsedBy(spec, compose);
  const declared = new Set(requires ?? []);
  if (requires !== undefined) {
    for (const c of needed) if (c !== 'blank@1' && !declared.has(c)) problems.push(`requires must include "${c}"`);
  }
  const usesPartner = spec.ideas.some((idea) => idea.segments.some((s) => s.kind === 'image' && s.role === 'partner'));
  const couple = spec.referenceRole === 'couple';
  if (usesPartner && !couple) problems.push('a template with a partner photo must set referenceRole "couple"');
  if (couple && !usesPartner) problems.push('referenceRole "couple" needs a partner photo in the sentence');
  const length = worstCasePromptLength(spec, compose);
  if (length > MAX_PROMPT_LENGTH - 50) problems.push(`worst-case prompt is ${length} characters; the server limit is ${MAX_PROMPT_LENGTH} (keep a 50 character margin)`);
  return problems;
}
