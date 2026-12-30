import { categoryOrder, wallRows } from '../CategoryDetailScreen';
import type { Category, Style } from '../../domain/styleCatalog';

const style = (id: string) => ({ id, name: id }) as unknown as Style;
const cat = (id: string, n: number, extra: Partial<Category> = {}): Category => ({
  id,
  name: id,
  layout: 'scroller',
  styles: Array.from({ length: n }, (_, i) => style(`${id}${i}`)),
  ...extra,
});

describe('category wall', () => {
  const all = [cat('a', 2), cat('b', 4), cat('c', 1, { hiddenOnHome: true }), cat('d', 1)];

  it('starts at the tapped category, then the following ones, then the ones before', () => {
    expect(categoryOrder(all, 'b').map((c) => c.id)).toEqual(['b', 'd', 'a']);
  });

  it('lists a hidden category only when it is the one tapped', () => {
    expect(categoryOrder(all, 'c').map((c) => c.id)).toEqual(['c', 'd', 'a', 'b']);
  });

  it('is empty for a category that is gone', () => {
    expect(categoryOrder(all, 'zzz')).toEqual([]);
  });

  it('puts each category heading right before its tiles, three to a row', () => {
    const rows = wallRows([all[1], all[3]], 3);
    expect(rows.map((r) => (r.kind === 'heading' ? `#${r.category.id}` : r.styles.length))).toEqual(['#b', 3, 1, '#d', 1]);
  });
});
