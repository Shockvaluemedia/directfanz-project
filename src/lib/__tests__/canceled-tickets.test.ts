jest.mock('@/lib/prisma', () => ({
  prisma: {
    events: { findMany: jest.fn(), findFirst: jest.fn() },
    live_streams: { findMany: jest.fn(), findFirst: jest.fn() },
    purchases: { findMany: jest.fn() },
    users: { findUnique: jest.fn() },
  },
}));
jest.mock('@/lib/stripe', () => ({ stripe: { refunds: { create: jest.fn() } } }));
jest.mock('@/lib/notifications', () => ({ sendEmail: jest.fn() }));

import { emailCanceledTicketRefund, refundCanceledTickets } from '@/lib/canceled-tickets';
import { sendEmail } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const refund = stripe.refunds.create as jest.Mock;
const ticket = (id: string) => ({
  id,
  stripePaymentIntentId: `pi_${id}`,
  stripeAccountId: 'acct_artist',
  platformFee: '1',
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  db.events.findMany.mockResolvedValue([{ id: 'show' }]);
  db.live_streams.findMany.mockResolvedValue([]);
  db.purchases.findMany.mockResolvedValue([ticket('a'), ticket('b')]);
  refund.mockResolvedValue({});
});

describe('refundCanceledTickets', () => {
  it('sends all the money back from the artist’s account, with our fee, once per ticket', async () => {
    expect(await refundCanceledTickets('show')).toEqual({ refunded: 2, failed: 0 });
    expect(refund).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_a', refund_application_fee: true }),
      { stripeAccount: 'acct_artist', idempotencyKey: 'canceled-ticket-refund-a' }
    );
  });

  it('leaves our fee out when there was none, since Stripe would refuse the refund', async () => {
    db.purchases.findMany.mockResolvedValue([{ ...ticket('a'), platformFee: '0' }]);
    await refundCanceledTickets('show');
    expect(refund.mock.calls[0][0]).not.toHaveProperty('refund_application_fee');
  });

  it('only looks at paid tickets of canceled shows and of parties that never started', async () => {
    await refundCanceledTickets('show');
    expect(db.events.findMany.mock.calls[0][0].where).toEqual({ id: 'show', status: 'CANCELED' });
    expect(db.live_streams.findMany.mock.calls[0][0].where).toEqual({
      id: 'show',
      status: 'CANCELLED',
      startedAt: null,
    });
    expect(db.purchases.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'PAID',
      stripePaymentIntentId: { not: null },
      OR: [
        { itemType: 'EVENT_TICKET', itemId: { in: ['show'] } },
        { itemType: 'LIVE_STREAM_TICKET', itemId: { in: [] } },
      ],
    });
  });

  it('does nothing when nothing is canceled', async () => {
    db.events.findMany.mockResolvedValue([]);
    expect(await refundCanceledTickets()).toEqual({ refunded: 0, failed: 0 });
    expect(db.purchases.findMany).not.toHaveBeenCalled();
  });

  it('carries on past one that fails, and accepts one refunded already', async () => {
    refund
      .mockRejectedValueOnce(new Error('disputed'))
      .mockRejectedValueOnce({ code: 'charge_already_refunded' });
    expect(await refundCanceledTickets()).toEqual({ refunded: 1, failed: 1 });
  });

  it('goes through more tickets than one batch, without repeating any', async () => {
    const first = Array.from({ length: 500 }, (_, i) => ticket(String(i).padStart(3, '0')));
    db.purchases.findMany.mockResolvedValueOnce(first).mockResolvedValueOnce([ticket('z')]);
    expect(await refundCanceledTickets()).toEqual({ refunded: 501, failed: 0 });
    expect(db.purchases.findMany.mock.calls[1][0].where.id).toEqual({ gt: '499' });
  });
});

describe('emailCanceledTicketRefund', () => {
  const purchase = {
    fanId: 'fan',
    itemType: 'EVENT_TICKET',
    itemId: 'show',
    title: 'Live <b>',
    amount: '12.5',
  };

  it('tells the buyer what was refunded', async () => {
    db.events.findFirst.mockResolvedValue({ id: 'show' });
    db.users.findUnique.mockResolvedValue({ email: 'fan@example.test' });
    await emailCanceledTicketRefund(purchase);
    const email = (sendEmail as jest.Mock).mock.calls[0][0];
    expect(email.to).toBe('fan@example.test');
    expect(email.text).toContain('$12.50');
    expect(email.html).not.toContain('<b>');
  });

  it('stays quiet when the show is still on, and never throws', async () => {
    db.events.findFirst.mockResolvedValue(null);
    await emailCanceledTicketRefund(purchase);
    db.events.findFirst.mockRejectedValue(new Error('db down'));
    await expect(emailCanceledTicketRefund(purchase)).resolves.toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
