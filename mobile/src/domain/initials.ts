// mobile/src/domain/initials.ts
//
// Design/design_handoff_profile, "Initials rules":
//   * the first letter of each of the first two words of the name,
//     uppercased ("Maya Rao" -> MR, "Maya" -> M);
//   * no name -> the email's first letter;
//   * at most 2 characters, and "a letter" is a grapheme, so an emoji or a
//     combining sequence is taken whole rather than split into halves.

/** The first user-perceived character of `word`. `Intl.Segmenter` where the
 *  engine has it (Hermes does on current RN); otherwise the first code
 *  point plus any combining marks / variation selectors / ZWJ runs after
 *  it, which covers accents and the common emoji sequences. */
function firstGrapheme(word: string): string {
  if (!word) return '';
  const Segmenter = (Intl as unknown as { Segmenter?: new (l?: string, o?: object) => Intl.Segmenter })
    .Segmenter;
  if (Segmenter) {
    const first = new Segmenter(undefined, { granularity: 'grapheme' }).segment(word)[Symbol.iterator]().next();
    if (!first.done) return first.value.segment;
  }
  const match = word.match(/^(?:\P{M}(?:\p{M}|️|‍\P{M})*)/u);
  return match ? match[0] : Array.from(word)[0];
}

export function initialsFor(name: string | null | undefined, email?: string | null): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    return words
      .slice(0, 2)
      .map((w) => firstGrapheme(w).toLocaleUpperCase())
      .join('');
  }
  const address = (email ?? '').trim();
  return address ? firstGrapheme(address).toLocaleUpperCase() : '';
}
