jest.mock('@/lib/prisma', () => ({
  prisma: {
    users: { findUnique: jest.fn() },
    artists: { upsert: jest.fn(), updateMany: jest.fn(), findUnique: jest.fn() },
    companies: { updateMany: jest.fn(), findUnique: jest.fn() },
    company_people: { findFirst: jest.fn() },
  },
}));
jest.mock('@/lib/stripe', () => ({
  stripe: { accounts: { retrieve: jest.fn() } },
  createStripeConnectAccount: jest.fn(),
  createAccountLink: jest.fn(),
  createLoginLink: jest.fn(),
}));

import {
  getArtistPayoutState,
  getCompanyPayoutState,
  startArtistPayouts,
  startCompanyPayouts,
} from '@/lib/payout-account';
import { prisma } from '@/lib/prisma';
import {
  createAccountLink,
  createLoginLink,
  createStripeConnectAccount,
  stripe,
} from '@/lib/stripe';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const retrieve = stripe.accounts.retrieve as jest.Mock;
const create = createStripeConnectAccount as jest.Mock;
const link = createAccountLink as jest.Mock;
const login = createLoginLink as jest.Mock;

const artist = (stripeAccountId: string | null, isStripeOnboarded = false, over = {}) =>
  db.users.findUnique.mockResolvedValue({
    email: 'artist@example.test',
    displayName: 'Test Artist',
    role: 'ARTIST',
    status: 'ACTIVE',
    artists: { stripeAccountId, isStripeOnboarded },
    ...over,
  });
const account = (details_submitted: boolean, charges_enabled: boolean, payouts_enabled: boolean) =>
  retrieve.mockResolvedValue({ details_submitted, charges_enabled, payouts_enabled });

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  process.env.STRIPE_SECRET_KEY = 'sk_test_placeholder';
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test';
  link.mockResolvedValue('https://connect.example.test/setup');
  login.mockResolvedValue('https://connect.example.test/login');
});

describe('payout state', () => {
  it('is NONE without asking Stripe when nothing was started', async () => {
    artist(null);
    expect(await getArtistPayoutState('a1')).toBe('NONE');
    expect(retrieve).not.toHaveBeenCalled();
  });

  it.each([
    [false, false, false, 'STARTED'],
    [true, false, false, 'CHECKING'],
    [true, true, false, 'HELD'],
    [true, true, true, 'READY'],
  ])('reads details %s, charges %s, payouts %s as %s', async (d, c, p, expected) => {
    artist('acct_1');
    account(d, c, p);
    expect(await getArtistPayoutState('a1')).toBe(expected);
  });

  it('opens and closes sales in step with Stripe', async () => {
    artist('acct_1', false);
    account(true, true, true);
    await getArtistPayoutState('a1');
    expect(db.artists.updateMany).toHaveBeenLastCalledWith({
      where: { userId: 'a1', stripeAccountId: 'acct_1', isStripeOnboarded: false },
      data: { isStripeOnboarded: true },
    });

    artist('acct_1', true);
    account(true, false, false);
    await getArtistPayoutState('a1');
    expect(db.artists.updateMany).toHaveBeenLastCalledWith({
      where: { userId: 'a1', stripeAccountId: 'acct_1', isStripeOnboarded: true },
      data: { isStripeOnboarded: false },
    });
  });

  it('never takes a seller off sale because Stripe did not answer', async () => {
    artist('acct_1', true);
    retrieve.mockRejectedValue(new Error('timeout'));
    expect(await getArtistPayoutState('a1')).toBe('UNKNOWN');
    expect(db.artists.updateMany).not.toHaveBeenCalled();
  });
});

describe('starting setup', () => {
  it('opens an account, saves it and comes back to the payouts page', async () => {
    artist(null);
    create.mockResolvedValue('acct_new');
    db.artists.findUnique.mockResolvedValue({ stripeAccountId: 'acct_new' });

    expect(await startArtistPayouts('a1')).toBe('https://connect.example.test/setup');
    expect(create).toHaveBeenCalledWith('artist@example.test', 'Test Artist', 'artist-a1');
    expect(link).toHaveBeenCalledWith(
      'acct_new',
      'https://app.example.test/dashboard/artist/payouts?setup=expired',
      'https://app.example.test/dashboard/artist/payouts?setup=done'
    );
  });

  it('uses the account on record when another request saved one first', async () => {
    artist(null);
    create.mockResolvedValue('acct_second');
    db.artists.findUnique.mockResolvedValue({ stripeAccountId: 'acct_first' });
    await startArtistPayouts('a1');
    expect(link.mock.calls[0][0]).toBe('acct_first');
  });

  it('continues an unfinished account instead of refusing or opening another', async () => {
    artist('acct_1');
    account(false, false, false);
    await startArtistPayouts('a1');
    expect(create).not.toHaveBeenCalled();
    expect(link.mock.calls[0][0]).toBe('acct_1');
  });

  it('opens the seller’s own Stripe page once everything is done', async () => {
    artist('acct_1', true);
    account(true, true, true);
    expect(await startArtistPayouts('a1')).toBe('https://connect.example.test/login');
    expect(link).not.toHaveBeenCalled();
  });

  it('refuses fans, closed accounts, a silent Stripe and a missing key', async () => {
    artist(null, false, { role: 'FAN' });
    await expect(startArtistPayouts('a1')).rejects.toMatchObject({ status: 403 });
    artist(null, false, { status: 'BANNED' });
    await expect(startArtistPayouts('a1')).rejects.toMatchObject({ status: 403 });
    artist('acct_1');
    retrieve.mockRejectedValue(new Error('timeout'));
    await expect(startArtistPayouts('a1')).rejects.toMatchObject({ status: 502 });
    delete process.env.STRIPE_SECRET_KEY;
    artist(null);
    await expect(startArtistPayouts('a1')).rejects.toMatchObject({ status: 503 });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('company payouts', () => {
  it('looks only for an accepted owner of an internal company', async () => {
    db.company_people.findFirst.mockResolvedValue(null);
    await expect(getCompanyPayoutState('u1', 'c1')).rejects.toMatchObject({ status: 403 });
    await expect(startCompanyPayouts('u1', 'c1')).rejects.toMatchObject({ status: 403 });
    expect(db.company_people.findFirst.mock.calls[0][0].where).toEqual({
      companyId: 'c1',
      userId: 'u1',
      role: 'OWNER',
      status: 'ACCEPTED',
      company: { internal: true },
    });
  });

  it('saves the account on the company and returns to its page', async () => {
    db.company_people.findFirst.mockResolvedValue({
      company: { name: 'Test Label', stripeAccountId: null, isStripeOnboarded: false },
      user: { email: 'owner@example.test', status: 'ACTIVE' },
    });
    create.mockResolvedValue('acct_c');
    db.companies.findUnique.mockResolvedValue({ stripeAccountId: 'acct_c' });
    await startCompanyPayouts('u1', 'c1');
    expect(create).toHaveBeenCalledWith('owner@example.test', 'Test Label', 'company-c1');
    expect(db.companies.updateMany).toHaveBeenCalledWith({
      where: { id: 'c1', stripeAccountId: null },
      data: { stripeAccountId: 'acct_c', isStripeOnboarded: false },
    });
    expect(link.mock.calls[0][2]).toBe('https://app.example.test/company?id=c1&setup=done');
  });
});
