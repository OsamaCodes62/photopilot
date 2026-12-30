// Paywall layout 5a (Design/design_handoff_paywall_rn).
//
// The plan rows and their prices cannot be seen in a local build — they need
// real RevenueCat products, which a dev build has none of. So the behaviour
// that only exists once offers ARE present gets covered here: the preselected
// recommendation, the badges, that Continue buys whatever is selected, and the
// per-week figures.
//
// Two rules the handoff is emphatic about, both asserted below: the whole
// ladder is visible without a gesture, and a price is never invented.
import React from 'react';
import { fireEvent, render as rtlRender, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

const mockDispatch = jest.fn();
const mockBuyOffer = jest.fn();
const mockStoreOffers = jest.fn();
const mockRestore = jest.fn();
let mockCurrentPlan: string | null = null;
let mockCachedOffers: unknown[] | null = null;
let mockCachedPlan: string | null | undefined;

jest.mock('../../commerce/purchases', () => ({
  cachedOffers: () => mockCachedOffers,
  cachedPlanId: () => mockCachedPlan,
  currentPlanId: () => Promise.resolve(mockCurrentPlan),
  openSubscriptionSettings: () => Promise.resolve(),
  planChange: (current: string | null, target: string) =>
    current === null ? 'new' : current === target ? 'same' : 'upgrade',
  buyOffer: (...args: unknown[]) => mockBuyOffer(...args),
  restoreStorePurchases: (...args: unknown[]) => mockRestore(...args),
  storeOffers: (...args: unknown[]) => mockStoreOffers(...args),
}));
jest.mock('../../commerce/signIn', () => ({ isSignInCancelled: () => false }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn().mockResolvedValue(undefined) }));

import { PaywallScreen } from '../PaywallScreen';
import { useEntitlementStore } from '../../state/entitlementStore';
import { EDIT_CREDIT_COST, PRO_TIERS } from '../../commerce/pricing';

const METRICS = {
  frame: { x: 0, y: 0, width: 393, height: 852 },
  insets: { top: 59, left: 0, right: 0, bottom: 34 },
};

function offer(id: string, price: string, numeric: number) {
  return {
    id,
    title: id,
    price,
    kind: 'pro' as const,
    package: { product: { price: numeric, currencyCode: 'USD' } },
  };
}

/** `package.product` is what the per-week figure is computed from — the
 *  NUMERIC price and currency, never the localised price string. */
const OFFERS = [
  offer('photopilot_pro_weekly', '$2.99', 2.99),
  offer('photopilot_pro_monthly', '$7.99', 7.99),
  offer('photopilot_pro_quarterly', '$19.99', 19.99),
  offer('photopilot_pro_yearly', '$59.99', 59.99),
];

/** A row's accessibility label, built from the same table the screen renders
 *  from, so a tier's allowance changing updates both at once. */
function rowLabel(key: string, price?: string): string {
  const tier = PRO_TIERS.find((t) => t.key === key)!;
  const allowance = `${tier.credits.toLocaleString()} credits / ${tier.per}`;
  return price ? `${tier.label}, ${price}, ${allowance}` : `${tier.label}, ${allowance}`;
}

function screen() {
  return (
    <SafeAreaProvider initialMetrics={METRICS}>
      <PaywallScreen
        navigation={
          {
            getState: () => ({ routes: [{ name: 'Paywall' }] }),
            dispatch: mockDispatch,
          } as never
        }
        route={{ key: 'k', name: 'Paywall' } as never}
      />
    </SafeAreaProvider>
  );
}

function render() {
  return rtlRender(screen());
}

describe('PaywallScreen (5a)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockStoreOffers.mockResolvedValue(OFFERS);
    mockBuyOffer.mockResolvedValue(undefined);
    mockRestore.mockResolvedValue(undefined);
    useEntitlementStore.setState({ credits: 0, subscribed: false });
    mockCachedOffers = null;
    mockCachedPlan = undefined;
  });

  it('preselects yearly and marks it BEST VALUE, with POPULAR on monthly', async () => {
    const { findByLabelText, getByLabelText, getByText } = render();

    await findByLabelText(rowLabel('yearly', '$59.99'));
    expect(getByLabelText(rowLabel('yearly', '$59.99')).props.accessibilityState.checked).toBe(
      true,
    );
    expect(getByLabelText(rowLabel('weekly', '$2.99')).props.accessibilityState.checked).toBe(
      false,
    );
    expect(getByText('BEST VALUE')).toBeTruthy();
    expect(getByText('POPULAR')).toBeTruthy();
  });

  it('buys whatever is selected, not whatever was recommended', async () => {
    const { findByLabelText, getByLabelText, getByText } = render();

    await findByLabelText(rowLabel('monthly', '$7.99'));
    fireEvent.press(getByLabelText(rowLabel('monthly', '$7.99')));
    fireEvent.press(getByText('Continue'));

    await waitFor(() => expect(mockBuyOffer).toHaveBeenCalledTimes(1));
    expect(mockBuyOffer.mock.calls[0][0].id).toBe('photopilot_pro_monthly');
    // Purchase dismisses the paywall and returns the user to what they were
    // blocked on.
    await waitFor(() => expect(mockDispatch).toHaveBeenCalled());
  });

  it('shows a per-week figure on the longer plans, so the ladder is comparable', async () => {
    const { findByText, queryByText } = render();

    // 59.99 / 52 = 1.153… -> $1.15
    await findByText('$1.15 / week');
    // 7.99 / (52/12) = 1.843… -> $1.84
    expect(queryByText('$1.84 / week')).toBeTruthy();
    // Weekly IS per week; restating it would be noise.
    expect(queryByText('$2.99 / week')).toBeNull();
  });

  it('omits the per-week figure rather than guessing when there is no numeric price', async () => {
    mockStoreOffers.mockResolvedValue([
      { id: 'photopilot_pro_yearly', title: 'y', price: '$59.99', kind: 'pro' },
    ]);
    const { findByLabelText, queryByText } = render();

    await findByLabelText(rowLabel('yearly', '$59.99'));
    // Anchored to a CURRENCY figure: the weekly tier's own allowance line
    // is "70 credits / week", which a looser pattern matches.
    expect(queryByText(/^[^a-z]*\d ?\/ week$/)).toBeNull();
  });

  it('shows all four plans without a gesture, even when the store returns nothing', async () => {
    // What a signed-out visitor sees: the ladder is the pitch, so it must not
    // depend on a network call having returned.
    mockStoreOffers.mockResolvedValue([]);
    const { findByText, getByText } = render();

    await findByText('Unlock more creativity');
    for (const tier of PRO_TIERS) {
      getByText(tier.label);
      getByText(`${tier.credits.toLocaleString()} credits / ${tier.per}`);
    }
  });

  it('does not promise what no plan delivers', async () => {
    // Every tier is a credit allowance, exports are the same resolution on
    // every plan, and there is no priority queue (plan/16 §5.1).
    mockStoreOffers.mockResolvedValue([]);
    const { findByText, queryByText } = render();

    await findByText('Unlock more creativity');
    expect(queryByText(/unlimited/i)).toBeNull();
    expect(queryByText(/full.resolution/i)).toBeNull();
    expect(queryByText(/priority/i)).toBeNull();
  });

  it('never invents a price the store has not given it', async () => {
    mockStoreOffers.mockResolvedValue([]);
    const { findByText, queryByText } = render();

    await findByText('Unlock more creativity');
    expect(queryByText(/\$/)).toBeNull();
  });

  it('retries the load WITHOUT signing in, then buys the selected plan', async () => {
    // Reading a price never requires an account, so the recovery path re-reads
    // the store rather than opening a sign-in sheet. Sign-in happens inside
    // `buyOffer`, at the purchase itself.
    mockStoreOffers.mockResolvedValueOnce([]).mockResolvedValueOnce(OFFERS);
    const { findByText, getByText, getByLabelText } = render();

    await findByText('Unlock more creativity');
    fireEvent.press(getByLabelText(rowLabel('monthly')));
    fireEvent.press(getByText('Continue'));

    await waitFor(() => expect(mockBuyOffer).toHaveBeenCalledTimes(1));
    expect(mockBuyOffer.mock.calls[0][0].id).toBe('photopilot_pro_monthly');
  });

  it('shows the quota pill, in credits, only when a standard edit is unaffordable', async () => {
    const { queryByLabelText, rerender } = render();
    await waitFor(() => expect(queryByLabelText('0 credits left')).toBeTruthy());

    useEntitlementStore.setState({ credits: EDIT_CREDIT_COST.standard - 1 });
    rerender(screen());
    expect(queryByLabelText(`${EDIT_CREDIT_COST.standard - 1} credits left`)).toBeTruthy();

    useEntitlementStore.setState({ credits: 3 * EDIT_CREDIT_COST.standard });
    rerender(screen());
    expect(queryByLabelText(`${3 * EDIT_CREDIT_COST.standard} credits left`)).toBeNull();
  });

  it('marks the plan a subscriber holds and offers a switch to another', async () => {
    mockCurrentPlan = 'photopilot_pro_monthly';
    useEntitlementStore.setState({ subscribed: true });
    const { findByText, getByText } = render();

    expect(await findByText('CURRENT')).toBeTruthy();
    // The held plan is not the selection, so the button offers a switch.
    expect(getByText('Switch to Yearly')).toBeTruthy();
    mockCurrentPlan = null;
  });

  it('treats a store plan the backend has not credited as held, not as a new purchase', async () => {
    // A sandbox test purchase or a failed sync: the store says Weekly, the
    // backend still says Free. Buying another plan must be a switch.
    mockCurrentPlan = 'photopilot_pro_weekly';
    useEntitlementStore.setState({ subscribed: false });
    const { findByText, getByText } = render();

    expect(await findByText('CURRENT')).toBeTruthy();
    expect(getByText('Switch to Yearly')).toBeTruthy();
    mockCurrentPlan = null;
  });

  it('shows a loading state, not empty prices, until the store answers', async () => {
    let release: (offers: unknown[]) => void = () => undefined;
    mockStoreOffers.mockReturnValue(new Promise((resolve) => (release = resolve)));
    const { getByText, queryByText, findByText } = render();

    expect(getByText('Loading plans…')).toBeTruthy();
    expect(queryByText('—')).toBeNull();

    release(OFFERS);
    expect(await findByText('Continue')).toBeTruthy();
  });

  it('opens with prices already in place when launch fetched them', () => {
    mockCachedOffers = OFFERS;
    mockCachedPlan = null;
    const { getByText, queryByText } = render();

    // Synchronously on the first render: no wait, no loading state.
    expect(queryByText('Loading plans…')).toBeNull();
    expect(getByText('Continue')).toBeTruthy();
    expect(getByText(OFFERS[0].price)).toBeTruthy();
  });
});
