jest.mock('react-native', () => ({ Linking: {}, Platform: { OS: 'android' } }));
jest.mock('../../ai/sessionInstance', () => ({ sharedSession: null, sharedSessionApiUrl: null }));
jest.mock('../signIn', () => ({ signInWithApple: jest.fn(), signInWithGoogle: jest.fn(), useAccountStore: { getState: () => ({ userId: 'u' }) } }));
jest.mock('../me', () => ({ fetchMe: jest.fn() }));
jest.mock('../purchasesConfig', () => ({ purchasesConfig: jest.fn() }));
jest.mock('../../state/entitlementStore', () => ({ useEntitlementStore: { getState: () => ({}) } }));

import { planChange } from '../purchases';

describe('planChange', () => {
  it('treats a longer period as an upgrade', () => {
    expect(planChange('photopilot_pro_monthly', 'photopilot_pro_yearly')).toBe('upgrade');
    expect(planChange('photopilot_pro_weekly', 'photopilot_pro_quarterly')).toBe('upgrade');
  });
  it('treats a shorter period as a downgrade', () => {
    expect(planChange('photopilot_pro_yearly', 'photopilot_pro_monthly')).toBe('downgrade');
  });
  it('recognises the plan already held', () => {
    expect(planChange('photopilot_pro_monthly', 'photopilot_pro_monthly')).toBe('same');
  });
  it('is a new purchase with no plan held', () => {
    expect(planChange(null, 'photopilot_pro_monthly')).toBe('new');
  });
});
