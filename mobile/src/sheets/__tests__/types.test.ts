import { sheetShowsScrim } from '../types';

describe('sheetShowsScrim', () => {
  it('is false when no sheet is open', () => {
    expect(sheetShowsScrim(null)).toBe(false);
  });

  it('adjust and advanced (More tools) have no scrim — the photo insets instead', () => {
    expect(sheetShowsScrim('adjust')).toBe(false);
    expect(sheetShowsScrim('advanced')).toBe(false);
  });

  it('every other sheet dims the screen behind it', () => {
    for (const sheet of ['import', 'refine', 'history', 'export', 'menu'] as const) {
      expect(sheetShowsScrim(sheet)).toBe(true);
    }
  });
});
