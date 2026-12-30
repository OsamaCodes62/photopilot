// mobile/src/design/__tests__/tabBarClearance.test.ts
import { tabBar, tabBarClearance } from '../layout';
import { touch } from '../index';

describe('tabBarClearance', () => {
  // The pill floats a fixed gap above the SYSTEM inset, not the window edge
  // (app/TabBar.tsx). A scrolling tab screen has to reserve the same total,
  // or its last row ends up underneath the pill — which is what a flat 110
  // did on Android, where the bottom inset is ~48 rather than 0.
  it('is the pill, its gap, and breathing room — plus whatever the system takes', () => {
    expect(tabBarClearance(0)).toBe(tabBar.gap + touch.tabBar + tabBar.breathing);
  });

  it('grows by the safe-area inset', () => {
    expect(tabBarClearance(48) - tabBarClearance(0)).toBe(48);
  });

  it('still reserves the 110 it always did on a device with no bottom inset', () => {
    // The number this replaced, kept honest: three named terms that happen
    // to sum to what was hard-coded, not a changed layout.
    expect(tabBarClearance(0)).toBe(110);
  });
});
