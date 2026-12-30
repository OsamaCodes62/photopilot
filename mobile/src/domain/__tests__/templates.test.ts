import {
  CHARACTER_SWAP_TEMPLATE,
  FLUTED_GLASS_TEMPLATE,
  applyAtomicMentions,
  composeText,
  defaultTemplateSpec,
  displayLabel,
  findMentions,
  promptExcerpt,
  resolveTemplateSend,
  roleLabel,
  validateSpec,
  serializePrompt,
  slotsUsedBy,
  tokenizeSentence,
} from '../templates';
import type { TemplateSegment, TemplateSpec } from '../templates';
import { capabilitiesUsedBy } from '../templateInputs';

const fluted = FLUTED_GLASS_TEMPLATE.ideas[0].segments;
const swap = CHARACTER_SWAP_TEMPLATE.ideas[0].segments;

describe('composeText', () => {
  it('writes images as slot mentions and blanks as their values', () => {
    expect(composeText(fluted, {})).toBe(
      'Place @Photo 1 behind fluted glass in the style of @Photo 2, wearing white headphones, with soft, diffused light and a grey ribbed backdrop.'
    );
  });

  it('numbers by slot, not by position — the reference is @Photo 2 even when named first', () => {
    expect(composeText(swap, {})).toBe(
      'Replace the character in @Photo 2 with @Photo 1, while keeping the original style, composition, and background.'
    );
  });

  it('uses typed values over defaults, and brackets an empty blank', () => {
    const bg = FLUTED_GLASS_TEMPLATE.ideas[1].segments;
    expect(composeText(bg, {})).toContain('to [your preferred background],');
    expect(composeText(bg, { bg2: 'soft beige studio' })).toContain('to soft beige studio,');
  });
});

describe('slotsUsedBy', () => {
  it('lists each image once, in sentence order', () => {
    expect(slotsUsedBy(swap)).toEqual([2, 1]);
    expect(slotsUsedBy(FLUTED_GLASS_TEMPLATE.ideas[1].segments)).toEqual([1]);
  });
});

describe('serializePrompt', () => {
  const slots = { 1: { uri: 'photo' }, 2: { uri: 'ref' } };

  it('rewrites mentions to the image index the server will use', () => {
    const out = serializePrompt('Replace the character in @Photo 2 with @Photo 1.', slots, { hasMask: false });
    expect(out.prompt).toBe('Replace the character in image 2 with image 1.');
    expect(out.referenceUris).toEqual(['ref']);
    expect(out.imageCount).toBe(2);
    expect(out.missingSlots).toEqual([]);
  });

  it('shifts reference indices past the marked mask image', () => {
    const out = serializePrompt('Style @Photo 1 like @Photo 2', slots, { hasMask: true });
    expect(out.prompt).toBe('Style image 1 like image 3');
  });

  it('orders references by first mention, then unmentioned slots in slot order', () => {
    const slots3 = { 1: { uri: 'p' }, 2: { uri: 'r' }, 4: { uri: 'x4' } };
    const out = serializePrompt('Use @Photo 4 then @Photo 1', slots3, { hasMask: false });
    expect(out.referenceUris).toEqual(['x4', 'r']);
    expect(out.prompt).toBe('Use image 2 then image 1');
  });

  it('reports mentioned slots that are empty, and leaves unknown slots as text', () => {
    const out = serializePrompt('Put @Photo 1 in @Photo 2 and @Photo 9', { 1: { uri: 'p' }, 2: null }, { hasMask: false });
    expect(out.missingSlots).toEqual([2]);
    expect(out.prompt).toBe('Put image 1 in [upload Photo 2] and @Photo 9');
    expect(out.referenceUris).toEqual([]);
  });

  it('keeps numbers fixed when an earlier slot is removed', () => {
    const out = serializePrompt('Blend @Photo 3 into @Photo 1', { 1: { uri: 'p' }, 2: null, 3: { uri: 'x' } }, { hasMask: false });
    expect(out.prompt).toBe('Blend image 2 into image 1');
    expect(out.referenceUris).toEqual(['x']);
  });
});

describe('applyAtomicMentions', () => {
  const text = 'Place @Photo 1 behind glass';

  it('deletes a whole mention when a backspace lands inside it', () => {
    expect(applyAtomicMentions(text, 'Place @Photo  behind glass')).toBe('Place  behind glass');
    expect(applyAtomicMentions(text, 'Place @Phot 1 behind glass')).toBe('Place  behind glass');
  });

  it('leaves ordinary edits alone', () => {
    expect(applyAtomicMentions(text, 'Place @Photo 1 behind glas')).toBe('Place @Photo 1 behind glas');
    expect(applyAtomicMentions(text, text + '!')).toBe(text + '!');
  });

  it('leaves a replacement that also typed text alone', () => {
    expect(applyAtomicMentions(text, 'Place @Phoxo 1 behind glass')).toBe('Place @Phoxo 1 behind glass');
  });
});

describe('findMentions / displayLabel', () => {
  it('finds every mention with its range', () => {
    expect(findMentions('@Photo 1 and @Photo 12')).toEqual([
      { slot: 1, start: 0, end: 8 },
      { slot: 12, start: 13, end: 22 },
    ]);
  });

  it('spells mentions the way the user saw them', () => {
    expect(displayLabel('Swap @Photo 2 with @Photo 1')).toBe('Swap Photo 2 with Photo 1');
  });
});

describe('promptExcerpt', () => {
  it('shows about four words before and three after, with ellipses', () => {
    // 1j's own example: "… in the style of [Reference], wearing white …"
    expect(promptExcerpt(fluted, 'ref', {})).toEqual({
      before: '… in the style of',
      after: ', wearing white …',
    });
  });

  it('is null when the sentence does not mention that image', () => {
    expect(promptExcerpt(FLUTED_GLASS_TEMPLATE.ideas[1].segments, 'ref', {})).toBeNull();
  });
});

describe('tokenizeSentence', () => {
  it('splits text into words and keeps the spaces around tags', () => {
    const tokens = tokenizeSentence([
      { kind: 'text', text: 'Place ' },
      { kind: 'image', role: 'photo' },
      { kind: 'text', text: ', now' },
    ]);
    expect(tokens).toEqual([
      { kind: 'word', text: 'Place', spaceAfter: true },
      { kind: 'image', role: 'photo', spaceAfter: false },
      { kind: 'word', text: ',', spaceAfter: true },
      { kind: 'word', text: 'now', spaceAfter: false },
    ]);
  });
});

describe('defaultTemplateSpec', () => {
  it('wraps a plain style prompt around the user photo', () => {
    const spec = defaultTemplateSpec('Headshot', 'Convert to a professional headshot.', false);
    expect(composeText(spec.ideas[0].segments, {})).toBe('In @Photo 1, convert to a professional headshot.');
    expect(spec.generatingStep).toBe('Applying Headshot');
  });
});

describe('resolveTemplateSend', () => {
  const both = { 1: { uri: 'photo' }, 2: { uri: 'scene' } };

  it('marks Character swap as a scene edit, with the scene first on the wire', () => {
    const out = resolveTemplateSend(CHARACTER_SWAP_TEMPLATE, composeText(swap, {}), both, { hasMask: false });
    expect(out.referenceRole).toBe('scene');
    expect(out.referenceUris).toEqual(['scene']);
    expect(out.prompt).toBe(
      'Replace the character in image 2 with image 1, while keeping the original style, composition, and background.'
    );
  });

  it('keeps the scene as image 2 even when an extra is mentioned first', () => {
    const slots = { ...both, 3: { uri: 'hat' } };
    const out = resolveTemplateSend(CHARACTER_SWAP_TEMPLATE, 'Put the hat in @Photo 3 on @Photo 1 inside @Photo 2', slots, {
      hasMask: false,
    });
    expect(out.referenceRole).toBe('scene');
    expect(out.referenceUris).toEqual(['scene', 'hat']);
    expect(out.prompt).toBe('Put the hat in image 3 on image 1 inside image 2');
  });

  it('falls back to a style edit once the scene is gone, or with a mask', () => {
    const noScene = resolveTemplateSend(CHARACTER_SWAP_TEMPLATE, 'Make @Photo 1 warmer', { 1: { uri: 'p' }, 2: null }, {
      hasMask: false,
    });
    expect(noScene.referenceRole).toBe('style');
    const masked = resolveTemplateSend(CHARACTER_SWAP_TEMPLATE, composeText(swap, {}), both, { hasMask: true });
    expect(masked.referenceRole).toBe('style');
  });

  it('leaves a style template alone', () => {
    const out = resolveTemplateSend(FLUTED_GLASS_TEMPLATE, composeText(fluted, {}), both, { hasMask: false });
    expect(out.referenceRole).toBe('style');
    expect(out.referenceUris).toEqual(['scene']);
  });
});


describe('a couple template', () => {
  const t = (text: string): TemplateSegment => ({ kind: 'text', text });
  const COUPLE: TemplateSpec = {
    referenceRole: 'couple',
    generatingStep: 'Making your portrait',
    copy: { refTitle: '', refSub: '', photoTitle: '', photoSub: '', bothSub: '', refNeed: '' },
    ideas: [
      {
        label: 'Couple',
        isTemplate: true,
        // The partner is named BEFORE the reference on purpose.
        segments: [t('Recreate '), { kind: 'image', role: 'partner' }, t(' and '), { kind: 'image', role: 'photo' }, t(' in the look of '), { kind: 'image', role: 'ref' }, t('.')],
      },
    ],
  };
  const slots = { 1: { uri: 'you' }, 2: { uri: 'reference' }, 3: { uri: 'partner' } };
  const text = composeText(COUPLE.ideas[0].segments, {});

  it('names the partner as @Photo 3, the reference as @Photo 2 and the user as @Photo 1', () => {
    expect(text).toBe('Recreate @Photo 3 and @Photo 1 in the look of @Photo 2.');
    expect(slotsUsedBy(COUPLE.ideas[0].segments).sort()).toEqual([1, 2, 3]);
    expect(roleLabel('partner')).toBe("Partner's photo");
  });

  it('sends the reference first and the partner second, whatever the sentence mentions first', () => {
    const out = resolveTemplateSend(COUPLE, text, slots, { hasMask: false });
    expect(out.referenceRole).toBe('couple');
    expect(out.referenceUris).toEqual(['reference', 'partner']);
    expect(out.referenceSlots).toEqual([2, 3]);
    expect(out.imageCount).toBe(3);
    expect(out.prompt).toBe('Recreate image 3 and image 1 in the look of image 2.');
  });

  it('is only a couple with both pictures, and never with a mask', () => {
    expect(resolveTemplateSend(COUPLE, text, { 1: { uri: 'you' }, 2: { uri: 'reference' } }, { hasMask: false }).referenceRole).toBe('style');
    expect(resolveTemplateSend(COUPLE, text, { 1: { uri: 'you' }, 3: { uri: 'partner' } }, { hasMask: false }).referenceRole).toBe('style');
    expect(resolveTemplateSend(COUPLE, text, slots, { hasMask: true }).referenceRole).toBe('style');
  });

  it('needs the partner capability, and a partner image goes with the couple role and back', () => {
    expect(capabilitiesUsedBy(COUPLE)).toContain('partner@1');
    expect(validateSpec(COUPLE, ['blank@1', 'partner@1'])).toEqual([]);
    expect(validateSpec(COUPLE, ['blank@1'])).toContain('requires must include "partner@1"');
    expect(validateSpec({ ...COUPLE, referenceRole: 'style' }, ['blank@1', 'partner@1'])).toContain(
      'a template with a partner photo must set referenceRole "couple"'
    );
    const noPartner = { ...COUPLE, ideas: [{ ...COUPLE.ideas[0], segments: [t('Make '), { kind: 'image', role: 'photo' } as TemplateSegment, t(' nicer.')] }] };
    expect(validateSpec(noPartner, ['blank@1'])).toContain('referenceRole "couple" needs a partner photo in the sentence');
  });
});
