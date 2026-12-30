import { initialsFor } from '../initials';

describe('initialsFor', () => {
  it('takes the first letter of the first two words', () => {
    expect(initialsFor('Maya Rao')).toBe('MR');
    expect(initialsFor('maya ann rao')).toBe('MA');
    expect(initialsFor('  Maya   Rao  ')).toBe('MR');
  });

  it('uses one letter for a one-word name', () => {
    expect(initialsFor('Maya')).toBe('M');
  });

  it('falls back to the email when there is no name', () => {
    expect(initialsFor('', 'maya.r@gmail.com')).toBe('M');
    expect(initialsFor(null, 'zed@example.com')).toBe('Z');
    expect(initialsFor('   ', undefined)).toBe('');
  });

  it('keeps an emoji or accented letter whole', () => {
    expect(initialsFor('👩🏽‍🎨 Rao')).toBe('👩🏽‍🎨R');
    expect(initialsFor('élodie durand')).toBe('ÉD');
    expect(initialsFor('李 小龙')).toBe('李小');
  });
});
