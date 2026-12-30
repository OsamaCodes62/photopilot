import { CHARACTER_SWAP_TEMPLATE, FLUTED_GLASS_TEMPLATE, FREE_EDIT_SPEC } from '../templates';
import {
  addTile,
  canAddExtra,
  canSend,
  initialFreeEditorState,
  initialTemplateEditorState,
  missingSlots,
  pickCopy,
  promptText,
  sendSlots,
  slotLabel,
  stackSlots,
  templateEditorReducer,
} from '../templateEditor';
import type { TemplateEditorAction, TemplateEditorState } from '../templateEditor';
import type { TemplateSpec } from '../templates';

const photo = { uri: 'photo.jpg' };
const ref = { uri: 'ref.jpg' };

function run(spec: TemplateSpec, actions: TemplateEditorAction[], start = initialTemplateEditorState(photo, ref)) {
  return actions.reduce<TemplateEditorState>((s, a) => templateEditorReducer(spec, s, a), start);
}

describe('guided mode', () => {
  it('starts ready to send with prefilled blanks and both images', () => {
    const s = initialTemplateEditorState(photo, ref);
    expect(stackSlots(FLUTED_GLASS_TEMPLATE, s)).toEqual([1, 2]);
    expect(canSend(FLUTED_GLASS_TEMPLATE, s)).toBe(true);
  });

  it('switching to an idea with an empty blank disables Send until it is filled', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'selectIdea', index: 1 }]);
    expect(canSend(FLUTED_GLASS_TEMPLATE, s)).toBe(false);
    // The reference is not used by "Change background", so it leaves the stack.
    expect(stackSlots(FLUTED_GLASS_TEMPLATE, s)).toEqual([1]);
    const filled = run(FLUTED_GLASS_TEMPLATE, [{ type: 'setBlank', key: 'bg2', value: 'beach' }], s);
    expect(canSend(FLUTED_GLASS_TEMPLATE, filled)).toBe(true);
    expect(filled.dirty).toBe(true);
  });

  it('keeps blank values per key across idea switches', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'setBlank', key: 'prop', value: 'a red scarf' },
      { type: 'selectIdea', index: 2 },
      { type: 'selectIdea', index: 0 },
    ]);
    expect(promptText(FLUTED_GLASS_TEMPLATE, s)).toContain('wearing a red scarf');
  });

  it('removing the reference turns its tag into Upload image and blocks Send', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'removeSlot', slot: 2 }]);
    expect(missingSlots(FLUTED_GLASS_TEMPLATE, s)).toEqual([2]);
    expect(canSend(FLUTED_GLASS_TEMPLATE, s)).toBe(false);
    // …but an idea whose sentence doesn't need it can still be sent.
    const other = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'selectIdea', index: 1 },
      { type: 'setBlank', key: 'bg2', value: 'beach' },
    ], s);
    expect(canSend(FLUTED_GLASS_TEMPLATE, other)).toBe(true);
  });

  it('Photo 1 is always needed, even by a sentence that does not mention it', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'removeSlot', slot: 1 }]);
    expect(missingSlots(FLUTED_GLASS_TEMPLATE, s)).toEqual([1]);
  });

  it('closes the tray when its last image goes', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'toggleTray' },
      { type: 'removeSlot', slot: 1 },
      { type: 'removeSlot', slot: 2 },
    ]);
    expect(s.trayOpen).toBe(false);
  });
});

describe('picker', () => {
  it('a single missing image opens a one-step pick that fills the same slot', () => {
    let s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'removeSlot', slot: 2 }, { type: 'requestFill', slot: 2 }]);
    expect(s.pick).toMatchObject({ slot: 2, steps: 1 });
    expect(pickCopy(FLUTED_GLASS_TEMPLATE, s, s.pick!).title).toBe('Choose a style reference');
    s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'fillSlot', slot: 2, attachment: { uri: 'new.jpg' } }], s);
    expect(s.pick).toBeNull();
    expect(s.slots[2]).toEqual({ uri: 'new.jpg' });
    expect(canSend(FLUTED_GLASS_TEMPLATE, s)).toBe(true);
  });

  it('with both images gone, starts at Photo 1 whichever tag was tapped, then goes on to the reference', () => {
    let s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'removeSlot', slot: 1 },
      { type: 'removeSlot', slot: 2 },
      { type: 'requestFill', slot: 2 },
    ]);
    expect(s.pick).toMatchObject({ slot: 1, step: 1, steps: 2 });
    expect(pickCopy(FLUTED_GLASS_TEMPLATE, s, s.pick!).stepLabel).toBe('STEP 1 OF 2 · BOTH IMAGES NEEDED');
    s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'fillSlot', slot: 1, attachment: photo }], s);
    expect(s.pick).toMatchObject({ slot: 2, step: 2, steps: 2 });
    expect(pickCopy(FLUTED_GLASS_TEMPLATE, s, s.pick!)).toMatchObject({
      title: 'Choose a style reference',
      stepLabel: 'STEP 2 OF 2',
    });
  });

  it('cancel stops the sequence and keeps what was filled', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'removeSlot', slot: 1 },
      { type: 'removeSlot', slot: 2 },
      { type: 'requestFill', slot: 1 },
      { type: 'fillSlot', slot: 1, attachment: photo },
      { type: 'cancelPick' },
    ]);
    expect(s.pick).toBeNull();
    expect(s.slots[1]).toEqual(photo);
    expect(s.slots[2]).toBeNull();
  });

  it('adds no extras while guided — the + tile only puts back what the sentence uses', () => {
    let s = run(FLUTED_GLASS_TEMPLATE, []);
    // Both of the sentence's images are there: no + at all.
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toBeNull();
    expect(canAddExtra(s)).toBe(false);
    expect(run(FLUTED_GLASS_TEMPLATE, [{ type: 'requestExtra' }], s).pick).toBeNull();
    // Remove the reference: + comes back, and asks for the reference.
    s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'removeSlot', slot: 2 }], s);
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toEqual({ kind: 'fill', slot: 2 });
    // Put it back and + is gone again: never more than the sentence has.
    s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'requestFill', slot: 2 },
      { type: 'fillSlot', slot: 2, attachment: { uri: 'ref2' } },
    ], s);
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toBeNull();
  });

  it('asks for Photo 1 first when several of the sentence images are missing', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'removeSlot', slot: 2 },
      { type: 'removeSlot', slot: 1 },
    ]);
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toEqual({ kind: 'fill', slot: 1 });
  });

  it('once edited as text, extras are numbered from 3, never reuse a number, and cap at three images', () => {
    let s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'convertToFull' }]);
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toEqual({ kind: 'extra', enabled: true });
    s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'requestExtra' }], s);
    expect(s.pick).toMatchObject({ slot: 3, extra: true });
    expect(pickCopy(FLUTED_GLASS_TEMPLATE, s, s.pick!).subtitle).toBe(
      'Attached as Photo 3. Mention it in your prompt as @Photo 3.'
    );
    s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'fillSlot', slot: 3, attachment: { uri: 'x3' } },
      { type: 'removeSlot', slot: 3 },
      { type: 'requestExtra' },
    ], s);
    expect(s.pick).toMatchObject({ slot: 4 });
    s = run(FLUTED_GLASS_TEMPLATE, [{ type: 'fillSlot', slot: 4, attachment: { uri: 'x4' } }], s);
    // Photo 1 + the reference + one extra is the three-image cap.
    expect(canAddExtra(s)).toBe(false);
    expect(addTile(FLUTED_GLASS_TEMPLATE, s)).toEqual({ kind: 'extra', enabled: false });
    expect(run(FLUTED_GLASS_TEMPLATE, [{ type: 'requestExtra' }], s).pick).toBeNull();
    expect(stackSlots(FLUTED_GLASS_TEMPLATE, s)).toEqual([1, 2, 4]);
  });
});

describe('full mode', () => {
  it('converts the guided sentence to numbered mentions, one way', () => {
    const s = run(CHARACTER_SWAP_TEMPLATE, [{ type: 'convertToFull' }]);
    expect(s.mode).toBe('full');
    expect(s.fullText).toBe(
      'Replace the character in @Photo 2 with @Photo 1, while keeping the original style, composition, and background.'
    );
    expect(slotLabel(s, 2)).toBe('Photo 2');
    // Idea chips do nothing any more.
    expect(run(CHARACTER_SWAP_TEMPLATE, [{ type: 'selectIdea', index: 1 }], s).ideaIndex).toBe(0);
  });

  it('drops a reference the guided sentence was not using', () => {
    const s = run(FLUTED_GLASS_TEMPLATE, [
      { type: 'selectIdea', index: 1 },
      { type: 'setBlank', key: 'bg2', value: 'beach' },
      { type: 'convertToFull' },
    ]);
    expect(Object.keys(sendSlots(FLUTED_GLASS_TEMPLATE, s))).toEqual(['1']);
  });

  it('a removed image leaves its mention in place and blocks Send until filled or deleted', () => {
    let s = run(CHARACTER_SWAP_TEMPLATE, [{ type: 'convertToFull' }, { type: 'removeSlot', slot: 2 }]);
    expect(s.fullText).toContain('@Photo 2');
    expect(canSend(CHARACTER_SWAP_TEMPLATE, s)).toBe(false);
    s = run(CHARACTER_SWAP_TEMPLATE, [{ type: 'setFullText', text: 'Put @Photo 1 on a beach' }], s);
    expect(canSend(CHARACTER_SWAP_TEMPLATE, s)).toBe(true);
  });

  it('deletes mentions atomically', () => {
    const s = run(CHARACTER_SWAP_TEMPLATE, [
      { type: 'convertToFull' },
      { type: 'setFullText', text: 'Use @Photo 1' },
      { type: 'setFullText', text: 'Use @Photo ' },
    ]);
    expect(s.fullText).toBe('Use ');
  });
});

describe('ordinary editor (no template)', () => {
  const FREE = FREE_EDIT_SPEC;

  it('takes Photo 1 plus two attachments, and no more', () => {
    const s = run(FREE, [
      { type: 'requestExtra' },
      { type: 'fillSlot', slot: 2, attachment: { uri: 'x2' } },
      { type: 'requestExtra' },
      { type: 'fillSlot', slot: 3, attachment: { uri: 'x3' } },
    ], initialFreeEditorState(photo));
    expect(canAddExtra(s)).toBe(false);
    // Removing one frees a place again, under a new number.
    const freed = run(FREE, [{ type: 'removeSlot', slot: 2 }, { type: 'requestExtra' }], s);
    expect(freed.pick).toMatchObject({ slot: 4 });
  });

  it('starts in text mode with just Photo 1, and numbers extras from Photo 2', () => {
    let s = initialFreeEditorState(photo);
    expect(s.mode).toBe('full');
    expect(canSend(FREE, s)).toBe(false);
    s = run(FREE, [{ type: 'requestExtra' }], s);
    expect(s.pick).toMatchObject({ slot: 2, extra: true });
    expect(pickCopy(FREE, s, s.pick!).subtitle).toBe(
      'Attached as Photo 2. Mention it in your prompt as @Photo 2.'
    );
    s = run(FREE, [
      { type: 'fillSlot', slot: 2, attachment: { uri: 'x2' } },
      { type: 'setFullText', text: 'Make @Photo 1 look like @Photo 2' },
    ], s);
    expect(s.extras).toEqual([2]);
    expect(slotLabel(s, 2)).toBe('Photo 2');
    expect(stackSlots(FREE, s)).toEqual([1, 2]);
    expect(canSend(FREE, s)).toBe(true);
  });

  it('a removed extra is re-asked for as Photo N, not as a reference', () => {
    const s = run(FREE, [
      { type: 'requestExtra' },
      { type: 'fillSlot', slot: 2, attachment: { uri: 'x2' } },
      { type: 'setFullText', text: 'Use @Photo 2' },
      { type: 'removeSlot', slot: 2 },
      { type: 'requestFill', slot: 2 },
    ], initialFreeEditorState(photo));
    expect(pickCopy(FREE, s, s.pick!).title).toBe('Choose Photo 2');
  });
});
