import { feeRateFor, hasPlus, plusBreakEvenCents } from '../artist-plan';
import { calculatePlatformFeeCents, platformFeePercentForStripe } from '../stripe';

const now = new Date('2027-01-15T00:00:00Z');
const later = new Date('2027-02-15T00:00:00Z');

describe('artist plans', () => {
  it('charges a free artist 10%', () => {
    expect(calculatePlatformFeeCents(2000, feeRateFor({ plan: 'free' }, now))).toBe(200);
  });

  it('charges a Plus artist 5%', () => {
    const rate = feeRateFor({ plan: 'plus', planEndsAt: later }, now);
    expect(calculatePlatformFeeCents(2000, rate)).toBe(100);
    expect(platformFeePercentForStripe(rate)).toBe(5);
  });

  it.each([
    ['the plan has ended', { plan: 'plus', planEndsAt: now }],
    ['the end date is missing', { plan: 'plus', planEndsAt: null }],
    ['a free artist has a leftover end date', { plan: 'free', planEndsAt: later }],
    ['no plan is recorded', {}],
  ])('goes back to 10%% when %s', (_label, artist) => {
    expect(hasPlus(artist, now)).toBe(false);
    expect(feeRateFor(artist, now)).toBe(0.1);
  });

  it('knows when Plus pays for itself', () => {
    expect(plusBreakEvenCents()).toBe(38000);
  });
});
