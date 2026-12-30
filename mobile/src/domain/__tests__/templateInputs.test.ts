import {
  composeText,
  expandOptional,
  tokenizeSentence,
  validateSpec,
} from '../templates';
import type { TemplateSegment, TemplateSpec } from '../templates';
import {
  LIST_SEPARATOR,
  capabilitiesUsedBy,
  cleanList,
  effectiveValues,
  fieldsOf,
  firstIssue,
  inputsReady,
  joinItems,
  missingCapabilities,
  normalizeHashtag,
  resolveValue,
  worstCasePromptLength,
} from '../templateInputs';
import type { ListInput, TemplateInput } from '../templateInputs';

const t = (text: string) => ({ kind: 'text' as const, text });
const photo: TemplateSegment = { kind: 'image', role: 'photo' };

const COPY = { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' };

/** The enamel-pin sheet: the person plus pins for their hobbies, an optional
 *  name tag and an optional one-word tag. */
const PIN_INPUTS: TemplateInput[] = [
  { kind: 'text', key: 'name', label: 'NAME', required: false, maxLength: 12 },
  { kind: 'text', key: 'trait', label: 'ONE WORD', required: false, maxLength: 14 },
  { kind: 'list', key: 'hobbies', label: 'HOBBIES', itemLabel: 'hobby', required: true, min: 3, max: 8, itemMaxLength: 20, suggestions: ['tennis', 'cooking'] },
];
const PIN_SEGMENTS: TemplateSegment[] = [
  t('Turn the person in '),
  photo,
  t(' into an enamel-pin illustration, surrounded by enamel pins for: '),
  { kind: 'list', key: 'hobbies', placeholder: 'your hobbies' },
  { kind: 'optional', key: 'name', segments: [t(', a name tag reading '), { kind: 'blank', key: 'name', placeholder: 'your name', defaultValue: '' }] },
  { kind: 'optional', key: 'trait', segments: [t(', a second tag reading '), { kind: 'blank', key: 'trait', placeholder: 'a word', defaultValue: '' }] },
  t('.'),
];
const PIN_SPEC: TemplateSpec = {
  ideas: [{ label: 'Pins', isTemplate: true, segments: PIN_SEGMENTS }],
  generatingStep: 'Making your pins',
  copy: COPY,
  inputs: PIN_INPUTS,
};

const hobbies = (...items: string[]) => joinItems(items);

describe('hashtags', () => {
  it('turns words into one valid tag', () => {
    expect(normalizeHashtag('Summer Fun!')).toBe('#SummerFun');
    expect(normalizeHashtag('#already')).toBe('#already');
    expect(normalizeHashtag('  ##a b ')).toBe('#ab');
  });
  it('is empty when nothing usable is left', () => {
    expect(normalizeHashtag('  ! ? ')).toBe('');
    expect(normalizeHashtag('')).toBe('');
  });
});

describe('lists', () => {
  const list: ListInput = { kind: 'list', key: 'h', required: true, min: 2, max: 3, itemMaxLength: 5 };
  it('trims, drops empties and repeats (ignoring case), cuts long items, caps at max', () => {
    const raw = hobbies(' tennis ', '', 'Tennis', 'cooking', 'photography', 'chess', 'extra');
    expect(cleanList(raw, list)).toEqual(['tenni', 'cooki', 'photo']);
  });
  it('keeps empty items as typed so a trailing separator survives', () => {
    expect(joinItems(['a', ''])).toBe(`a${LIST_SEPARATOR}`);
  });
  it('applies an item transform', () => {
    const tags: ListInput = { kind: 'list', key: 'tags', required: false, max: 5, itemTransform: 'hashtag', join: ' ' };
    expect(resolveValue('tags', { tags: hobbies('Summer Fun', 'beach day') }, [tags])).toBe('#SummerFun #beachday');
  });
});

describe('required, optional and default', () => {
  const required: TemplateInput = { kind: 'text', key: 'k', required: true };
  const optionalDefault: TemplateInput = { kind: 'text', key: 'k', required: false, default: 'Sample' };
  const optionalNone: TemplateInput = { kind: 'text', key: 'k', required: false };
  const seg = (defaultValue = ''): TemplateSegment[] => [t('x '), { kind: 'blank', key: 'k', placeholder: 'a thing', defaultValue }];

  it('required with no default blocks Generate until filled, and says so', () => {
    expect(inputsReady(seg(), {}, [required])).toBe(false);
    expect(firstIssue(seg(), {}, [required])).toEqual({ key: 'k', message: 'Required' });
    expect(inputsReady(seg(), { k: 'hi' }, [required])).toBe(true);
    expect(firstIssue(seg(), { k: 'hi' }, [required])).toBeNull();
  });
  it('optional with a default sends the default', () => {
    expect(inputsReady(seg(), {}, [optionalDefault])).toBe(true);
    expect(composeText(seg(), {}, [optionalDefault])).toBe('x Sample');
  });
  it('optional with no default is left out', () => {
    expect(inputsReady(seg(), {}, [optionalNone])).toBe(true);
    expect(composeText(seg(), {}, [optionalNone])).toBe('x ');
  });
  it('a blank with no declared input keeps its original rules', () => {
    // No default: the original "required". A default: ready, and an emptied
    // field still shows its bracketed placeholder, as it always did.
    expect(inputsReady(seg(), {}, undefined)).toBe(false);
    expect(inputsReady(seg('sample'), {}, undefined)).toBe(true);
    expect(composeText(seg(), {}, undefined)).toBe('x [a thing]');
    expect(composeText(seg('sample'), { k: '' }, undefined)).toBe('x [a thing]');
    expect(composeText(seg('sample'), {}, undefined)).toBe('x sample');
  });
  it('rejects a hashtag field that has nothing usable', () => {
    const tag: TemplateInput = { kind: 'text', key: 'k', required: false, transform: 'hashtag' };
    expect(firstIssue(seg(), { k: '!!!' }, [tag])).toEqual({ key: 'k', message: 'Not a valid hashtag' });
    expect(composeText(seg(), { k: 'Summer Fun' }, [tag])).toBe('x #SummerFun');
  });
  it('a choice needs one of its options unless it has a default', () => {
    const choice: TemplateInput = { kind: 'choice', key: 'k', required: true, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] };
    expect(inputsReady(seg(), {}, [choice])).toBe(false);
    expect(inputsReady(seg(), { k: 'b' }, [choice])).toBe(true);
    expect(inputsReady(seg(), { k: 'zzz' }, [choice])).toBe(false);
    expect(composeText(seg(), { k: 'b' }, [choice])).toBe('x b');
    const withDefault: TemplateInput = { ...choice, default: 'a' } as TemplateInput;
    expect(composeText(seg(), {}, [withDefault])).toBe('x a');
  });
});

describe('the enamel-pin sheet', () => {
  const full = { hobbies: hobbies('tennis', 'cooking', 'camera'), name: 'Janice', trait: 'curious' };

  it('needs at least three hobbies', () => {
    expect(inputsReady(PIN_SEGMENTS, {}, PIN_INPUTS)).toBe(false);
    expect(firstIssue(PIN_SEGMENTS, { hobbies: hobbies('tennis', 'cooking') }, PIN_INPUTS)).toEqual({ key: 'hobbies', message: 'Add at least 3' });
    expect(inputsReady(PIN_SEGMENTS, { hobbies: hobbies('tennis', 'cooking', 'camera') }, PIN_INPUTS)).toBe(true);
  });
  it('writes the name and word fragments only when they are filled', () => {
    expect(composeText(PIN_SEGMENTS, full, PIN_INPUTS)).toBe(
      'Turn the person in @Photo 1 into an enamel-pin illustration, surrounded by enamel pins for: tennis, cooking, camera, a name tag reading Janice, a second tag reading curious.'
    );
    expect(composeText(PIN_SEGMENTS, { hobbies: full.hobbies }, PIN_INPUTS)).toBe(
      'Turn the person in @Photo 1 into an enamel-pin illustration, surrounded by enamel pins for: tennis, cooking, camera.'
    );
    expect(composeText(PIN_SEGMENTS, { ...full, trait: '' }, PIN_INPUTS)).toContain('a name tag reading Janice.');
  });
  it('lists its fields in sentence order, one per key', () => {
    expect(fieldsOf(PIN_SEGMENTS, PIN_INPUTS).map((f) => f.key)).toEqual(['hobbies', 'name', 'trait']);
  });
  it('a send uses a list as typed and a text field left empty as nothing', () => {
    const fields = fieldsOf(PIN_SEGMENTS, PIN_INPUTS);
    expect(effectiveValues(fields, { hobbies: full.hobbies })).toMatchObject({ hobbies: full.hobbies, name: '', trait: '' });
  });
  it('expands optional fragments for the guided sentence', () => {
    const flat = expandOptional(PIN_SEGMENTS);
    expect(flat.some((s) => s.kind === 'optional')).toBe(false);
    const tokens = tokenizeSentence(PIN_SEGMENTS);
    const kinds = tokens.filter((x) => x.kind === 'blank' || x.kind === 'list').map((x) => x.kind);
    expect(kinds).toEqual(['list', 'blank', 'blank']);
    for (const token of tokens) {
      if (token.kind === 'blank' || token.kind === 'list') expect(['blank', 'list']).toContain(flat[token.segmentIndex].kind);
    }
  });
  it('declares what it needs from the app', () => {
    expect(capabilitiesUsedBy(PIN_SPEC).sort()).toEqual(['blank@1', 'list@1', 'optional@1']);
    expect(missingCapabilities(['list@1', 'optional@1'])).toEqual([]);
    expect(missingCapabilities(['list@1', 'time-travel@9'])).toEqual(['time-travel@9']);
  });
  it('is publishable, and its worst case fits the server limit', () => {
    expect(validateSpec(PIN_SPEC, ['list@1', 'optional@1'])).toEqual([]);
    const worst = worstCasePromptLength(PIN_SPEC, composeText);
    expect(worst).toBeGreaterThan(120);
    expect(worst).toBeLessThan(1000);
  });
});

describe('a hashtag caption', () => {
  const spec: TemplateSpec = {
    ideas: [
      {
        label: 'Caption',
        isTemplate: true,
        segments: [
          t('Put '),
          photo,
          t(' in a polaroid with the caption '),
          { kind: 'blank', key: 'caption', placeholder: 'your caption', defaultValue: '' },
          { kind: 'optional', key: 'tags', segments: [t(' and the hashtags '), { kind: 'list', key: 'tags', placeholder: 'hashtags' }] },
          t('.'),
        ],
      },
    ],
    generatingStep: 'x',
    copy: COPY,
    inputs: [
      { kind: 'text', key: 'caption', label: 'CAPTION', required: true, maxLength: 40 },
      { kind: 'list', key: 'tags', label: 'HASHTAGS', required: false, max: 4, itemMaxLength: 20, itemTransform: 'hashtag', join: ' ' },
    ],
  };
  it('needs a caption, takes hashtags if given, normalises them', () => {
    const seg = spec.ideas[0].segments;
    expect(inputsReady(seg, {}, spec.inputs)).toBe(false);
    expect(composeText(seg, { caption: 'Summer' }, spec.inputs)).toBe('Put @Photo 1 in a polaroid with the caption Summer.');
    expect(composeText(seg, { caption: 'Summer', tags: hobbies('beach day', '#sun') }, spec.inputs)).toBe(
      'Put @Photo 1 in a polaroid with the caption Summer and the hashtags #beachday #sun.'
    );
  });
  it('needs the hashtag capability', () => {
    expect(capabilitiesUsedBy(spec).sort()).toEqual(['blank@1', 'hashtag@1', 'list@1', 'optional@1']);
  });
});

describe('publish-time checks', () => {
  const base = (inputs: TemplateInput[], segments: TemplateSegment[] = [t('x '), { kind: 'blank', key: 'k', placeholder: 'p', defaultValue: '' }]): TemplateSpec => ({
    ideas: [{ label: 'x', isTemplate: true, segments }],
    generatingStep: 'x',
    copy: COPY,
    inputs,
  });
  it('flags an input no sentence uses and a key no input declares for a gate', () => {
    expect(validateSpec(base([{ kind: 'text', key: 'k', required: true }, { kind: 'text', key: 'ghost', required: false }]))).toContain(
      'input "ghost" is not used by any idea\'s sentence'
    );
    const gated = base([], [t('x'), { kind: 'optional', key: 'nope', segments: [t('y')] }]);
    expect(validateSpec(gated).join()).toContain('gated on "nope"');
  });
  it('flags a required text input with a default, bad limits and a wrong list', () => {
    const problems = validateSpec(
      base([{ kind: 'text', key: 'k', required: true, default: 'x', maxLength: 500 }])
    ).join('|');
    expect(problems).toContain('required text input cannot have a default');
    expect(problems).toContain('maxLength must be 1..80');
    expect(validateSpec(base([{ kind: 'list', key: 'k', required: true, min: 5, max: 2 }])).join()).toContain('min must be 1..max');
  });
  it('flags a prompt that could exceed the server limit', () => {
    const long = 'a'.repeat(5000);
    const spec = base([{ kind: 'text', key: 'k', required: true, maxLength: 80 }], [t(long), { kind: 'blank', key: 'k', placeholder: 'p', defaultValue: '' }]);
    expect(validateSpec(spec).join()).toContain('worst-case prompt');
  });
  it('a prompt past what older builds can send must declare longprompt@1, which hides it from them', () => {
    const spec = base([{ kind: 'text', key: 'k', required: true, maxLength: 80 }], [t('a'.repeat(2000)), { kind: 'blank', key: 'k', placeholder: 'p', defaultValue: '' }]);
    expect(validateSpec(spec, ['blank@1']).join()).toContain('requires must include "longprompt@1"');
    expect(validateSpec(spec, ['blank@1', 'longprompt@1'])).toEqual([]);
    expect(missingCapabilities(['longprompt@1'])).toEqual([]); // this build has it
  });
  it('flags capabilities left out of requires, and images inside an optional fragment', () => {
    expect(validateSpec(PIN_SPEC, ['list@1']).join()).toContain('requires must include "optional@1"');
    const bad = base([{ kind: 'text', key: 'k', required: false }], [
      { kind: 'optional', key: 'k', segments: [photo as never, { kind: 'blank', key: 'k', placeholder: 'p', defaultValue: '' }] },
    ]);
    expect(validateSpec(bad).join()).toContain('only text, blanks and lists');
  });
});

describe('the templates already in the app', () => {
  // Imported late: the seed pulls in every template.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { SEED_CATEGORIES } = require('../styleCatalog') as typeof import('../styleCatalog');
  const specs = SEED_CATEGORIES.flatMap((c) => c.styles.flatMap((s) => [s, ...(s.variants ?? [])]))
    .filter((s) => s.template)
    .map((s) => [s.id, s.template as TemplateSpec] as const);

  it.each(specs)('%s is publishable unchanged', (_id, spec) => {
    expect(validateSpec(spec)).toEqual([]);
  });
});

describe('the guided editor with declared inputs', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const editor = require('../templateEditor') as typeof import('../templateEditor');
  const photoAttachment = { uri: 'file:///me.jpg' };

  it('holds Send until a required list has enough items, then writes the sentence', () => {
    let state = editor.initialTemplateEditorState(photoAttachment, null);
    expect(editor.canSend(PIN_SPEC, state)).toBe(false);
    state = editor.templateEditorReducer(PIN_SPEC, state, { type: 'setBlank', key: 'hobbies', value: hobbies('tennis', 'cooking') });
    expect(editor.canSend(PIN_SPEC, state)).toBe(false);
    state = editor.templateEditorReducer(PIN_SPEC, state, { type: 'setBlank', key: 'hobbies', value: hobbies('tennis', 'cooking', 'camera') });
    expect(editor.canSend(PIN_SPEC, state)).toBe(true);
    expect(editor.promptText(PIN_SPEC, state)).toBe(
      'Turn the person in @Photo 1 into an enamel-pin illustration, surrounded by enamel pins for: tennis, cooking, camera.'
    );
  });

  it('"Edit as text" keeps the optional fragment only when its field was filled', () => {
    let state = editor.initialTemplateEditorState(photoAttachment, null);
    state = editor.templateEditorReducer(PIN_SPEC, state, { type: 'setBlank', key: 'hobbies', value: hobbies('a', 'b', 'c') });
    state = editor.templateEditorReducer(PIN_SPEC, state, { type: 'setBlank', key: 'name', value: 'Janice' });
    const full = editor.templateEditorReducer(PIN_SPEC, state, { type: 'convertToFull' });
    expect(full.fullText).toContain('a name tag reading Janice.');
  });
});
