// shared/template-spec-cases.json is what the backend's Python copy of these
// rules is tested against (backend/tests/test_template_spec.py). It is
// generated from THIS code, so if the rules change and the file is not
// regenerated, the two stop agreeing silently. This fails first.
//
//   node -r sucrase/register scripts/generate-template-spec-cases.js
import { composeText, validateSpec } from '../templates';
import type { TemplateSpec } from '../templates';
import { capabilitiesUsedBy, worstCasePromptLength } from '../templateInputs';

// Jest runs from mobile/; the file sits beside it in shared/.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('fs') as { readFileSync(path: string, encoding: string): string };
const file = `${process.cwd()}/../shared/template-spec-cases.json`;
const { cases, compose } = JSON.parse(fs.readFileSync(file, 'utf8')) as {
  cases: { name: string; spec: TemplateSpec; requires?: string[]; problems: string[]; worstCase: number; capabilities: string[] }[];
  compose: { name: string; spec: TemplateSpec; values: Record<string, string>; text: string }[];
};

describe('shared/template-spec-cases.json matches the app', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(validateSpec(c.spec, c.requires)).toEqual(c.problems);
    expect(worstCasePromptLength(c.spec, composeText)).toBe(c.worstCase);
    expect([...capabilitiesUsedBy(c.spec, composeText)].sort()).toEqual(c.capabilities);
  });
  it.each(compose.map((c) => [c.name, c] as const))('compose: %s', (_name, c) => {
    expect(composeText(c.spec.ideas[0].segments, c.values, c.spec.inputs)).toBe(c.text);
  });
});
