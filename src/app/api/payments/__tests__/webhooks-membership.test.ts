/** Membership events from the artist's own Stripe account: paid time, order and ownership. */
jest.mock('@/lib/prisma', () => ({
  prisma: {
    subscriptions: { findUnique: jest.fn(), update: jest.fn() },
    invoices: { upsert: jest.fn() },
    tiers: { update: jest.fn() },
    artists: { update: jest.fn(), findUnique: jest.fn() },
    payment_failures: { create: jest.fn() },
  },
}));
jest.mock('@/lib/stripe', () => ({ PLATFORM_FEE_RATE: 0.1 }));
jest.mock('next/headers', () => ({ headers: async () => ({ get: () => 'sig' }) }));
jest.mock('@/lib/notifications', () => ({ sendEmail: jest.fn() }));
jest.mock('@/lib/marketing-events', () => ({ emitMarketingEvent: jest.fn() }));
jest.mock('@/lib/purchases', () => ({}));
jest.mock('@/lib/stripe-webhook-idempotency', () => ({
  claimWebhookEvent: jest.fn(async () => 'claimed'),
  markWebhookEventFailed: jest.fn(async () => undefined),
  markWebhookEventProcessed: jest.fn(async () => undefined),
}));
jest.mock('@/lib/stripe-webhook-verify', () => ({
  isStripeWebhookConfigured: () => true,
  verifyStripeWebhook: jest.fn(),
}));

import { POST } from '../webhooks/route';
import { prisma } from '@/lib/prisma';
import { verifyStripeWebhook } from '@/lib/stripe-webhook-verify';

const db = prisma as any;
const seconds = (date: string) => new Date(date).getTime() / 1000;

function send(type: string, object: object, account = 'acct_artist') {
  (verifyStripeWebhook as jest.Mock).mockReturnValue({
    source: 'connect',
    event: { id: 'evt_1', type, account, created: 1, data: { object } },
  });
  return POST({ text: async () => '{}' } as any);
}

/** As Stripe sends it: the invoice's own period looks back, the line's is what was paid for. */
const invoice = (start: string, end: string, over = {}) => ({
  id: 'in_1',
  subscription: 'sub_stripe',
  amount_paid: 1000,
  amount_due: 1000,
  billing_reason: 'subscription_cycle',
  period_start: seconds(start),
  period_end: seconds(start),
  lines: {
    data: [
      { type: 'subscription', amount: 1000, period: { start: seconds(start), end: seconds(end) } },
    ],
  },
  ...over,
});

const member = (over = {}) =>
  db.subscriptions.findUnique.mockResolvedValue({
    id: 'sub_1',
    artistId: 'artist_1',
    fanId: 'fan_1',
    tierId: 'tier_1',
    status: 'ACTIVE',
    currentPeriodStart: new Date('2027-01-01'),
    currentPeriodEnd: new Date('2027-02-01'),
    ...over,
  });
const change = () => db.subscriptions.update.mock.calls[0][0].data;

describe('membership events', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    db.artists.findUnique.mockResolvedValue({ stripeAccountId: 'acct_artist' });
    member();
  });

  it('keeps access until the end of the time the invoice pays for', async () => {
    await send('invoice.payment_succeeded', invoice('2027-02-01', '2027-03-01'));
    expect(change()).toMatchObject({
      status: 'ACTIVE',
      currentPeriodStart: new Date('2027-02-01'),
      currentPeriodEnd: new Date('2027-03-01'),
    });
    expect(db.invoices.upsert.mock.calls[0][0].create.periodEnd).toEqual(new Date('2027-03-01'));
  });

  it('replaces the 30 days checkout guessed with the month that was paid', async () => {
    member({
      currentPeriodStart: new Date('2027-02-01T00:01:00Z'),
      currentPeriodEnd: new Date('2027-03-03T00:01:00Z'),
    });
    await send('invoice.payment_succeeded', invoice('2027-02-01', '2027-03-01'));
    expect(change().currentPeriodEnd).toEqual(new Date('2027-03-01'));
  });

  it('leaves the paid time alone when an old invoice arrives late', async () => {
    await send('invoice.payment_succeeded', invoice('2026-12-01', '2027-01-01'));
    expect(change()).not.toHaveProperty('currentPeriodEnd');
  });

  it('leaves the paid time alone for an invoice that only settles a price change', async () => {
    const adjustment = { type: 'subscription', proration: true, amount: 500 };
    await send(
      'invoice.payment_succeeded',
      invoice('2027-02-01', '2027-03-01', { lines: { data: [adjustment] } })
    );
    expect(change()).not.toHaveProperty('currentPeriodEnd');
  });

  it('does not reopen an ended membership', async () => {
    member({ status: 'CANCELED' });
    await send('invoice.payment_succeeded', invoice('2027-02-01', '2027-03-01'));
    expect(change()).not.toHaveProperty('status');
  });

  it('asks Stripe to send a first invoice again when the membership is not there yet', async () => {
    db.subscriptions.findUnique.mockResolvedValue(null);
    const first = invoice('2027-01-01', '2027-02-01', { billing_reason: 'subscription_create' });
    expect((await send('invoice.payment_succeeded', first)).status).toBe(500);
    const later = invoice('2027-01-01', '2027-02-01');
    expect((await send('invoice.payment_succeeded', later)).status).toBe(200);
  });

  it('follows a cancellation made or undone on Stripe’s own page', async () => {
    const at = seconds('2027-03-01');
    const subscription = {
      id: 'sub_stripe',
      status: 'active',
      current_period_start: seconds('2027-02-01'),
      current_period_end: at,
    };
    await send('customer.subscription.updated', { ...subscription, cancel_at: at });
    expect(change()).toMatchObject({ status: 'ACTIVE', cancelAt: new Date('2027-03-01') });
    db.subscriptions.update.mockClear();
    await send('customer.subscription.updated', { ...subscription, cancel_at: null });
    expect(change().cancelAt).toBeNull();
  });

  it.each([
    ['invoice.payment_succeeded', invoice('2027-02-01', '2027-03-01')],
    ['invoice.payment_failed', invoice('2027-02-01', '2027-03-01')],
    ['customer.subscription.updated', { id: 'sub_stripe', status: 'canceled' }],
    ['customer.subscription.deleted', { id: 'sub_stripe' }],
  ])('ignores %s from another artist’s account', async (type, object) => {
    expect((await send(type, object, 'acct_other')).status).toBe(200);
    expect(db.subscriptions.update).not.toHaveBeenCalled();
    expect(db.artists.update).not.toHaveBeenCalled();
    expect(db.tiers.update).not.toHaveBeenCalled();
  });
});
