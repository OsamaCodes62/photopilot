#!/usr/bin/env node
// Writes shared/template-spec-cases.json: template specs with the answers the
// APP'S rules give (domain/templateInputs.ts + domain/templates.ts). The
// backend's Python copy of the rules (backend/app/services/template_spec.py)
// is tested against the same file, so the admin page can never accept a
// template the app would refuse, or refuse one the app would accept.
//
//   node -r sucrase/register scripts/generate-template-spec-cases.js
//
// A jest test fails when this file no longer matches the app's rules, so a
// change to the rules means re-running this and committing the result.
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const { SEED_CATEGORIES } = require(path.join(root, 'src/domain/styleCatalog.ts'));
const { composeText, validateSpec } = require(path.join(root, 'src/domain/templates.ts'));
const { capabilitiesUsedBy, worstCasePromptLength } = require(path.join(root, 'src/domain/templateInputs.ts'));

const COPY = { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' };
const t = (text) => ({ kind: 'text', text });
const photo = { kind: 'image', role: 'photo' };
const partner = { kind: 'image', role: 'partner' };
const reference = { kind: 'image', role: 'ref' };
const blank = (key, placeholder = 'p', defaultValue = '') => ({ kind: 'blank', key, placeholder, defaultValue });
const spec = (segments, inputs, extra = {}) => ({
  ideas: [{ label: 'x', isTemplate: true, segments }],
  generatingStep: 'x',
  copy: COPY,
  ...(inputs ? { inputs } : {}),
  ...extra,
});

const authored = [
  ['pin sheet', spec(
    [t('Turn the person in '), photo, t(' into an enamel-pin illustration, surrounded by enamel pins for: '),
      { kind: 'list', key: 'hobbies', placeholder: 'your hobbies' },
      { kind: 'optional', key: 'name', segments: [t(', a name tag reading '), blank('name', 'your name')] },
      { kind: 'optional', key: 'trait', segments: [t(', a second tag reading '), blank('trait', 'a word')] }, t('.')],
    [{ kind: 'text', key: 'name', label: 'NAME', required: false, maxLength: 12 },
      { kind: 'text', key: 'trait', label: 'ONE WORD', required: false, maxLength: 14 },
      { kind: 'list', key: 'hobbies', label: 'HOBBIES', itemLabel: 'hobby', required: true, min: 3, max: 8, itemMaxLength: 20, suggestions: ['tennis'] }]),
    ['list@1', 'optional@1']],
  ['hashtag caption', spec(
    [t('Put '), photo, t(' in a polaroid with the caption '), blank('caption', 'your caption'),
      { kind: 'optional', key: 'tags', segments: [t(' and the hashtags '), { kind: 'list', key: 'tags', placeholder: 'hashtags' }] }, t('.')],
    [{ kind: 'text', key: 'caption', label: 'CAPTION', required: true, maxLength: 40 },
      { kind: 'list', key: 'tags', label: 'HASHTAGS', required: false, max: 4, itemMaxLength: 20, itemTransform: 'hashtag', join: ' ' }]),
    ['list@1', 'optional@1', 'hashtag@1']],
  ['choice', spec([t('In '), photo, t(' use a '), blank('mood', 'a mood')],
    [{ kind: 'choice', key: 'mood', label: 'MOOD', required: true, options: [{ value: 'warm', label: 'Warm' }, { value: 'cool', label: 'Cool' }] }]),
    ['choice@1']],
  ['required text with a default', spec([t('x '), blank('k')], [{ kind: 'text', key: 'k', required: true, default: 'x', maxLength: 500 }]), []],
  ['input nobody uses', spec([t('x '), blank('k')], [{ kind: 'text', key: 'k', required: true }, { kind: 'text', key: 'ghost', required: false }]), []],
  ['gate with no input', spec([t('x'), { kind: 'optional', key: 'nope', segments: [t('y')] }], []), []],
  ['image inside an optional', spec([{ kind: 'optional', key: 'k', segments: [photo, blank('k')] }], [{ kind: 'text', key: 'k', required: false }]), ['optional@1']],
  ['list with a bad range', spec([t('x '), { kind: 'list', key: 'k', placeholder: 'p' }], [{ kind: 'list', key: 'k', required: true, min: 5, max: 2 }]), ['list@1']],
  ['choice with one option and a stray default', spec([t('x '), blank('k')], [{ kind: 'choice', key: 'k', required: true, options: [{ value: 'a', label: 'A' }], default: 'z' }]), ['choice@1']],
  ['duplicate input keys', spec([t('x '), blank('k')], [{ kind: 'text', key: 'k', required: false }, { kind: 'text', key: 'k', required: false }]), []],
  ['list segment on a text input', spec([t('x '), { kind: 'list', key: 'k', placeholder: 'p' }], [{ kind: 'text', key: 'k', required: false }]), []],
  ['too long', spec([t('a'.repeat(5000)), blank('k')], [{ kind: 'text', key: 'k', required: true, maxLength: 80 }]), ['blank@1', 'longprompt@1']],
  ['long, declared', spec([t('a'.repeat(2500)), blank('k')], [{ kind: 'text', key: 'k', required: true, maxLength: 80 }]), ['blank@1', 'longprompt@1']],
  ['long, not declared', spec([t('a'.repeat(2500)), blank('k')], [{ kind: 'text', key: 'k', required: true, maxLength: 80 }]), ['blank@1']],
  ['couple', spec([t('Recreate '), reference, t(' with '), photo, t(' and '), partner, t('.')], undefined, { referenceRole: 'couple' }), ['partner@1']],
  ['couple with a name field', spec([t('Recreate '), reference, t(' with '), photo, t(' and '), partner, { kind: 'optional', key: 'names', segments: [t(', captioned '), blank('names', 'your names')] }, t('.')],
    [{ kind: 'text', key: 'names', label: 'NAMES', required: false, maxLength: 40 }], { referenceRole: 'couple' }), ['optional@1', 'partner@1']],
  ['partner photo without the couple role', spec([t('Put '), photo, t(' beside '), partner, t('.')]), ['partner@1']],
  ['couple role without a partner photo', spec([t('Make '), photo, t(' nicer.')], undefined, { referenceRole: 'couple' }), []],
  ['couple without declaring the capability', spec([t('Put '), photo, t(' beside '), partner, t('.')], undefined, { referenceRole: 'couple' }), ['blank@1']],
  ['missing capability declaration', spec([t('x'), { kind: 'list', key: 'k', placeholder: 'p' }], [{ kind: 'list', key: 'k', required: false, max: 3 }]), ['blank@1']],
];

const cases = [];
for (const [name, s, requires] of authored) {
  cases.push({
    name,
    spec: s,
    requires,
    problems: validateSpec(s, requires),
    worstCase: worstCasePromptLength(s, composeText),
    capabilities: capabilitiesUsedBy(s, composeText).sort(),
  });
}
// Every template already in the app is also a case: the Python rules must
// agree on all of them.
for (const category of SEED_CATEGORIES) {
  for (const style of category.styles) {
    for (const s of [style, ...(style.variants ?? [])]) {
      if (!s.template) continue;
      cases.push({
        name: `seed:${s.id}`,
        spec: s.template,
        problems: validateSpec(s.template, undefined),
        worstCase: worstCasePromptLength(s.template, composeText),
        capabilities: capabilitiesUsedBy(s.template, composeText).sort(),
      });
    }
  }
}

// `compose` cases: what a filled-in form turns into (the sentence the model
// gets), through the app's own composeText. Python must produce the same text.
const pin = authored[0][1];
const tag = authored[1][1];
const compose = [
  ['pin sheet, everything', pin, { hobbies: 'tennis\ncooking\ncamera', name: 'Janice', trait: 'curious' }],
  ['pin sheet, hobbies only', pin, { hobbies: 'tennis\ncooking\ncamera' }],
  ['pin sheet, repeats and blanks', pin, { hobbies: ' tennis \n\nTennis\ncooking', name: '' }],
  ['hashtags normalised', tag, { caption: 'Summer', tags: 'beach day\n#sun\n!!!' }],
  ['caption missing', tag, {}],
  ['choice', authored[2][1], { mood: 'cool' }],
  ['choice invalid', authored[2][1], { mood: 'zzz' }],
].map(([name, s, values]) => ({ name, spec: s, values, text: composeText(s.ideas[0].segments, values, s.inputs) }));

const out = path.resolve(root, '../shared/template-spec-cases.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify({ cases, compose }, null, 2)}\n`);
console.log(`${cases.length} validation cases, ${compose.length} compose cases -> ${out}`);
