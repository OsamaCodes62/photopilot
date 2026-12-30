// mobile/src/features/template-editor/useTypewriter.ts
//
// A placeholder that types itself: each phrase is typed out, held, deleted,
// and the next one begins — the empty field showing a few things it could
// say rather than one sample it has to say.
//
// A plain timer chain updating a string, not an animation value: the thing
// changing is TEXT, which only a re-render can put in a placeholder, and one
// short string a few dozen times a second is nothing. Off (the first phrase,
// whole and still) when `active` is false — the field is focused or has a
// value — and under Reduce Motion.
import { useEffect, useState } from 'react';
import { useReduceMotionEnabled } from '../../platform/reduceMotion';

const TYPE_MS = 58;
const DELETE_MS = 26;
/** How long a finished phrase stays up before it is taken back. */
const HOLD_MS = 1900;
/** Between one phrase gone and the next starting. */
const GAP_MS = 380;

export function useTypewriter(phrases: string[], active: boolean, startDelay = 0): string {
  const reduceMotion = useReduceMotionEnabled();
  const animate = active && !reduceMotion && phrases.length > 0;
  const [text, setText] = useState(phrases[0] ?? '');
  // Keyed on the phrases' content, not the array: callers build it inline.
  const key = phrases.join('\u0000');

  useEffect(() => {
    if (!animate) {
      setText(phrases[0] ?? '');
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let index = 0;
    // The first phrase starts fully typed — the field arrives already
    // showing the sample — and is taken back after the usual hold.
    let shown = phrases[0].length;
    let deleting = true;

    const tick = () => {
      const phrase = phrases[index];
      if (deleting) {
        if (shown > 0) {
          shown -= 1;
          setText(phrase.slice(0, shown));
          timer = setTimeout(tick, DELETE_MS);
          return;
        }
        deleting = false;
        index = (index + 1) % phrases.length;
        timer = setTimeout(tick, GAP_MS);
        return;
      }
      const next = phrases[index];
      if (shown < next.length) {
        shown += 1;
        setText(next.slice(0, shown));
        timer = setTimeout(tick, TYPE_MS);
        return;
      }
      deleting = true;
      timer = setTimeout(tick, HOLD_MS);
    };

    setText(phrases[0]);
    timer = setTimeout(tick, HOLD_MS + startDelay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `phrases`
  }, [animate, key, startDelay]);

  return text;
}
