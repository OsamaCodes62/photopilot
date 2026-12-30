// The one decision this screen makes: what the button says and where it
// goes. `Design/design_handoff_home_rn/README.md` §2 —
//
//   Label is "Unlock with Pro" when locked and the user is free, "Use this
//   style" otherwise. Under it, centred: "Or use 20 of your 120 credits" —
//   omit this line entirely when the balance is below the cost.
//
// "Locked" is `style.pro && !subscribed`, so a subscriber never sees the
// Pro copy on a Pro style.
import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockNavigate = jest.fn();
// Reassigned per test, so `useRoute` below can answer with a different
// style without re-mocking the module.
let mockStyleId = 'studio-light';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
  useRoute: () => ({ params: { styleId: mockStyleId } }),
}));

import { StyleDetailScreen } from '../StyleDetailScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { SEED_CATEGORIES, findStyle } from '../../domain/styleCatalog';

const METRICS = {
  frame: { x: 0, y: 0, width: 393, height: 852 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

/** A locked style and a free one, read from the seed rather than invented,
 *  so this test fails if the seed stops containing either. */
const PRO_STYLE = SEED_CATEGORIES.flatMap((c) => c.styles).find((s) => s.pro)!;
const FREE_STYLE = SEED_CATEGORIES.flatMap((c) => c.styles).find((s) => !s.pro)!;

function renderScreen() {
  return render(
    <SafeAreaProvider initialMetrics={METRICS}>
      <StyleDetailScreen />
    </SafeAreaProvider>
  );
}

describe('StyleDetailScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStyleId = PRO_STYLE.id;
    useEntitlementStore.setState({ credits: 120, subscribed: false });
  });

  it('sells Pro on a locked style, and offers credits as the alternative', () => {
    const { getByText } = renderScreen();

    expect(getByText('Unlock with Pro')).toBeTruthy();
    expect(getByText(`Or use ${PRO_STYLE.creditCost} of your 120 credits`)).toBeTruthy();
    expect(getByText('PRO')).toBeTruthy();
  });

  it('omits the credits line when the balance cannot cover the cost', () => {
    useEntitlementStore.setState({ credits: PRO_STYLE.creditCost - 1 });
    const { queryByText } = renderScreen();

    // A credits path the user cannot take is worse than no credits path.
    expect(queryByText(/Or use/)).toBeNull();
    expect(queryByText('Unlock with Pro')).toBeTruthy();
  });

  it('never shows a subscriber the Pro copy', () => {
    useEntitlementStore.setState({ subscribed: true });
    const { getByText, queryByText } = renderScreen();

    expect(getByText('Use this style')).toBeTruthy();
    expect(queryByText('PRO')).toBeNull();
    expect(queryByText(/Or use/)).toBeNull();
  });

  it('routes a locked tap to the paywall', () => {
    const { getByText } = renderScreen();
    fireEvent.press(getByText('Unlock with Pro'));

    expect(mockNavigate).toHaveBeenCalledWith('Paywall');
    expect(mockNavigate).not.toHaveBeenCalledWith('TemplateUpload', expect.anything());
  });

  it('takes an unlocked tap to the template upload screen', () => {
    mockStyleId = FREE_STYLE.id;
    const { getByText } = renderScreen();
    fireEvent.press(getByText('Use this style'));

    // Design/design_handoff_template_upload_flow 1a — and the credits are
    // spent on generate, not here, so nothing is debited.
    expect(mockNavigate).toHaveBeenCalledWith('TemplateUpload', { styleId: FREE_STYLE.id });
    expect(useEntitlementStore.getState().credits).toBe(120);
  });

  it('states the cost before the button', () => {
    mockStyleId = FREE_STYLE.id;
    const style = findStyle(SEED_CATEGORIES, FREE_STYLE.id)!;
    const { getByText } = renderScreen();

    expect(getByText(`${style.creditCost} CREDITS`)).toBeTruthy();
    expect(getByText('1 PHOTO')).toBeTruthy();
  });

  it('goes back rather than rendering an empty hero for a style that is gone', () => {
    mockStyleId = 'a-style-the-remote-config-dropped';
    const { getByText } = renderScreen();

    expect(getByText('This style is no longer available.')).toBeTruthy();
  });
});
