jest.mock('@/lib/stripe', () => ({
  stripe: {
    paymentIntents: { retrieve: jest.fn() },
    refunds: { create: jest.fn() },
    applicationFees: { retrieve: jest.fn(), createRefund: jest.fn() },
  },
}));
jest.mock('@/lib/purchases', () => ({
  PURCHASE_STATUS: { PAID: 'PAID', REVIEW: 'REVIEW' },
  purchaseEventType: () => 'drop.purchased',
}));
jest.mock('@/lib/drops', () => ({ confirmDropUnit: jest.fn() }));
jest.mock('@/lib/see/settlements', () => ({ recordPaidDrop: jest.fn() }));
jest.mock('@/lib/see/eligibility', () => ({
  PILOT_TERRITORY: 'US',
  canSellRelease: jest.fn(),
  hasVerifiedMarket: jest.fn(),
}));
jest.mock('@/lib/marketing-events', () => ({ emitMarketingEvent: jest.fn() }));

import { confirmDropUnit } from '@/lib/drops';
import { completeHeldPayment, refundHeldPayment, reviewDueAt } from '@/lib/payment-review';
import { returnPlatformFee } from '@/lib/platform-fee-return';
import { prisma } from '@/lib/prisma';
import { canSellRelease, hasVerifiedMarket } from '@/lib/see/eligibility';
import { recordPaidDrop } from '@/lib/see/settlements';
import { stripe } from '@/lib/stripe';

const db = prisma as any;
const api = stripe as any;
const held = {
  id: 'pur_1',
  fanId: 'fan_1',
  artistId: 'artist_1',
  itemType: 'DROP',
  itemId: 'drop_1',
  title: 'Single',
  amount: '10',
  platformFee: '1',
  currency: 'usd',
  status: 'REVIEW',
  reviewReason: 'LATE_PAYMENT',
  seeReleaseId: 'rel_1',
  stripeAccountId: 'acct_1',
  stripePaymentIntentId: 'pi_1',
  paidAt: new Date('2026-12-30T10:00:00Z'),
};
const charge = {
  paid: true,
  refunded: false,
  amount_refunded: 0,
  disputed: false,
  billing_details: { address: { country: 'US' } },
};
const intent = {
  status: 'succeeded',
  amount_received: 1000,
  currency: 'usd',
  latest_charge: charge,
};

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((callback: (tx: typeof db) => unknown) => callback(db));
  db.purchases.findUnique.mockResolvedValue(held);
  db.purchases.updateMany.mockResolvedValue({ count: 1 });
  db.artists.update.mockResolvedValue({});
  api.paymentIntents.retrieve.mockResolvedValue(intent);
  db.purchases.findFirst.mockResolvedValue(null);
  db.content.findFirst.mockResolvedValue(null);
  (canSellRelease as jest.Mock).mockResolvedValue(true);
  (hasVerifiedMarket as jest.Mock).mockResolvedValue(true);
  (confirmDropUnit as jest.Mock).mockResolvedValue(true);
});

describe('completeHeldPayment', () => {
  it('grants access, counts the sale in its own month and credits the artist', async () => {
    await completeHeldPayment('pur_1', 'admin_1');
    expect(db.purchases.updateMany).toHaveBeenCalledWith({
      where: { id: 'pur_1', status: 'REVIEW' },
      data: { status: 'PAID', reviewReason: null },
    });
    expect((recordPaidDrop as jest.Mock).mock.calls[0][1]).toMatchObject({
      amountMinor: 1000,
      platformFeeMinor: 100,
      paidAt: held.paidAt,
    });
    expect(confirmDropUnit).toHaveBeenCalledWith('drop_1', false, db);
    expect(db.artists.update.mock.calls[0][0].data).toEqual({ totalEarnings: { increment: 9 } });
  });

  it.each([
    ['is paused', () => (canSellRelease as jest.Mock).mockResolvedValue(false)],
    ['has no confirmed country', () => (hasVerifiedMarket as jest.Mock).mockResolvedValue(false)],
    ['is already owned', () => db.purchases.findFirst.mockResolvedValue({ id: 'other' })],
    [
      'was paid from another country',
      () =>
        api.paymentIntents.retrieve.mockResolvedValue({
          ...intent,
          latest_charge: { ...charge, billing_details: { address: { country: 'CA' } } },
        }),
    ],
    [
      'was partly refunded',
      () =>
        api.paymentIntents.retrieve.mockResolvedValue({
          ...intent,
          latest_charge: { ...charge, amount_refunded: 1 },
        }),
    ],
    [
      'is disputed',
      () =>
        api.paymentIntents.retrieve.mockResolvedValue({
          ...intent,
          latest_charge: { ...charge, disputed: true },
        }),
    ],
    [
      'was charged another amount',
      () => api.paymentIntents.retrieve.mockResolvedValue({ ...intent, amount_received: 999 }),
    ],
    [
      'was held for a wrong amount',
      () =>
        db.purchases.findUnique.mockResolvedValue({ ...held, reviewReason: 'PAYMENT_MISMATCH' }),
    ],
    [
      'was already settled',
      () => db.purchases.findUnique.mockResolvedValue({ ...held, status: 'PAID' }),
    ],
  ])('sells nothing when the order %s', async (_name, arrange) => {
    arrange();
    await expect(completeHeldPayment('pur_1', 'admin_1')).rejects.toMatchObject({ status: 409 });
    // Anything already written rolls back with the transaction.
    expect(recordPaidDrop).not.toHaveBeenCalled();
    expect(confirmDropUnit).not.toHaveBeenCalled();
    expect(db.artists.update).not.toHaveBeenCalled();
  });

  it('refuses a drop whose content was taken down', async () => {
    db.content.findFirst.mockResolvedValue({ id: 'content_1' });
    await expect(completeHeldPayment('pur_1', 'admin_1')).rejects.toMatchObject({ status: 409 });
    expect(db.artists.update).not.toHaveBeenCalled();
  });

  it('stops before crediting the artist when the drop is sold out or another admin won', async () => {
    (confirmDropUnit as jest.Mock).mockResolvedValue(false);
    await expect(completeHeldPayment('pur_1', 'admin_1')).rejects.toMatchObject({ status: 409 });
    db.purchases.updateMany.mockResolvedValue({ count: 0 });
    await expect(completeHeldPayment('pur_1', 'admin_1')).rejects.toMatchObject({ status: 409 });
    expect(db.artists.update).not.toHaveBeenCalled();
  });
});

describe('refundHeldPayment', () => {
  it('leaves the platform fee out when there was none', async () => {
    db.purchases.findUnique.mockResolvedValue({ ...held, platformFee: '0' });
    await refundHeldPayment('pur_1', 'admin_1');
    expect(api.refunds.create.mock.calls[0][0]).not.toHaveProperty('refund_application_fee');
  });

  it('refunds in full with the platform fee and leaves the status to Stripe', async () => {
    await refundHeldPayment('pur_1', 'admin_1');
    expect(api.refunds.create).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: 'pi_1', refund_application_fee: true }),
      { stripeAccount: 'acct_1', idempotencyKey: 'payment-review-refund-pur_1' }
    );
    expect(api.refunds.create.mock.calls[0][0]).not.toHaveProperty('amount');
    expect(db.purchases.updateMany).not.toHaveBeenCalled();
  });

  it('never refunds an order that is not held', async () => {
    db.purchases.findUnique.mockResolvedValue({ ...held, status: 'PAID' });
    await expect(refundHeldPayment('pur_1', 'admin_1')).rejects.toMatchObject({ status: 409 });
    expect(api.refunds.create).not.toHaveBeenCalled();
  });
});

it('gives two business days, skipping the weekend', () => {
  expect(reviewDueAt(new Date('2026-12-30T10:00:00Z')).toISOString()).toBe(
    '2027-01-01T10:00:00.000Z'
  );
  expect(reviewDueAt(new Date('2027-01-01T10:00:00Z')).toISOString()).toBe(
    '2027-01-05T10:00:00.000Z'
  );
});

describe('returnPlatformFee', () => {
  const refund = (amount_refunded: number, extra = {}) =>
    ({
      application_fee: 'fee_1',
      amount: 1000,
      amount_refunded,
      refunded: amount_refunded === 1000,
      ...extra,
    }) as any;
  const already = (amount_refunded: number) =>
    api.applicationFees.retrieve.mockResolvedValue({ amount: 99, amount_refunded });

  it.each([
    ['a partial refund in proportion, to the nearest cent', 250, 0, 25],
    ['only what is still owed after an earlier refund', 1000, 25, 74],
  ])('returns %s', async (_name, refunded, returned, due) => {
    already(returned);
    await returnPlatformFee(refund(refunded));
    expect(api.applicationFees.createRefund.mock.calls[0].slice(0, 2)).toEqual([
      'fee_1',
      { amount: due },
    ]);
  });

  it('does nothing when the fee is already back, or there was no fee', async () => {
    already(99);
    await returnPlatformFee(refund(1000));
    already(25);
    await returnPlatformFee(refund(100));
    await returnPlatformFee(refund(1000, { application_fee: null }));
    expect(api.applicationFees.createRefund).not.toHaveBeenCalled();
  });
});
