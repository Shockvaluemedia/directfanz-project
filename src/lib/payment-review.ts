import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';
import { confirmDropUnit } from '@/lib/drops';
import { logger } from '@/lib/logger';
import { emitMarketingEvent } from '@/lib/marketing-events';
import { prisma } from '@/lib/prisma';
import { PURCHASE_STATUS, purchaseEventType } from '@/lib/purchases';
import { canSellRelease, hasVerifiedMarket, PILOT_TERRITORY } from '@/lib/see/eligibility';
import { recordPaidDrop } from '@/lib/see/settlements';
import { stripe } from '@/lib/stripe';

/**
 * Payments held in REVIEW: charged, but without access and not counted as a sale.
 * An admin either completes the sale, which only works when every check passes now,
 * or refunds it in full. Nothing here can override a rights hold.
 */

const REVIEW_BUSINESS_DAYS = 2;

export class PaymentReviewError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'PaymentReviewError';
  }
}

const REASONS: Record<string, string> = {
  LATE_PAYMENT: 'The payment arrived after the checkout had closed.',
  PAYMENT_MISMATCH: 'The amount or currency paid is not what the order says.',
  MARKET_UNVERIFIED: "The buyer's country is not confirmed for this release.",
  RELEASE_UNAVAILABLE: 'The release was paused or off sale when the payment arrived.',
};

/** Two business days after the payment (Monday to Friday, UTC; holidays are not skipped). */
export function reviewDueAt(paidAt: Date): Date {
  const due = new Date(paidAt);
  for (let left = REVIEW_BUSINESS_DAYS; left > 0;) {
    due.setUTCDate(due.getUTCDate() + 1);
    if (due.getUTCDay() !== 0 && due.getUTCDay() !== 6) left--;
  }
  return due;
}

export interface PaymentUnderReview {
  id: string;
  title: string;
  buyer: string;
  /** What the order says. For a mismatch, the buyer paid something else. */
  amount: number;
  mismatch: boolean;
  currency: string;
  reason: string;
  paidAt: string | null;
  dueAt: string | null;
  overdue: boolean;
  /** A payment for a different amount can only be refunded. */
  canComplete: boolean;
}

const PAGE = 100;

export async function listPaymentsUnderReview(now = new Date()): Promise<{
  payments: PaymentUnderReview[];
  total: number;
}> {
  const where = { status: PURCHASE_STATUS.REVIEW };
  const [rows, total] = await Promise.all([
    prisma.purchases.findMany({
      where,
      orderBy: [{ paidAt: 'asc' }, { id: 'asc' }],
      take: PAGE,
      include: { users: { select: { displayName: true } } },
    }),
    prisma.purchases.count({ where }),
  ]);
  return {
    total,
    payments: rows.map(row => {
      const due = row.paidAt && reviewDueAt(row.paidAt);
      return {
        id: row.id,
        title: row.title,
        buyer: row.users.displayName,
        amount: Number(row.amount),
        mismatch: row.reviewReason === 'PAYMENT_MISMATCH',
        currency: row.currency,
        reason: REASONS[row.reviewReason ?? ''] ?? 'The payment could not be confirmed.',
        paidAt: row.paidAt?.toISOString() ?? null,
        dueAt: due?.toISOString() ?? null,
        overdue: Boolean(due && due < now),
        canComplete: row.itemType === 'DROP' && row.reviewReason !== 'PAYMENT_MISMATCH',
      };
    }),
  };
}

const cents = (value: { toString(): string }) => Math.round(Number(value.toString()) * 100);

async function heldPurchase(purchaseId: string) {
  const purchase = await prisma.purchases.findUnique({ where: { id: purchaseId } });
  if (!purchase) throw new PaymentReviewError('Payment not found', 404);
  if (purchase.status !== PURCHASE_STATUS.REVIEW) {
    throw new PaymentReviewError('This payment is no longer waiting for a decision', 409);
  }
  if (!purchase.stripePaymentIntentId) {
    throw new PaymentReviewError('This payment has no Stripe reference. Resolve it in Stripe', 409);
  }
  return { ...purchase, stripePaymentIntentId: purchase.stripePaymentIntentId };
}

const refuse = (message: string): never => {
  throw new PaymentReviewError(message, 409);
};

function checkPayment(
  intent: Stripe.PaymentIntent,
  order: { amount: { toString(): string }; currency: string; seeReleaseId: string | null }
) {
  const charge = intent.latest_charge as Stripe.Charge | null;
  if (
    intent.status !== 'succeeded' ||
    !charge?.paid ||
    intent.amount_received !== cents(order.amount) ||
    intent.currency !== order.currency.toLowerCase()
  ) {
    return refuse('Stripe does not show a full payment for this order');
  }
  if (charge.refunded || charge.amount_refunded > 0) refuse('This payment was already refunded');
  if (charge.disputed) refuse('The buyer has disputed this payment with their bank');
  if (order.seeReleaseId && charge.billing_details?.address?.country !== PILOT_TERRITORY) {
    refuse("The buyer's country is still not confirmed for this release");
  }
}

/** Finish a held sale. Every check a normal payment passes runs again, against Stripe itself. */
export async function completeHeldPayment(purchaseId: string, adminId: string): Promise<void> {
  const purchase = await heldPurchase(purchaseId);
  if (purchase.itemType !== 'DROP') refuse('Only drops can be completed here');
  if (purchase.reviewReason === 'PAYMENT_MISMATCH') {
    refuse('The amount paid is not what the order says, so it can only be refunded');
  }

  const amountMinor = cents(purchase.amount);
  if (purchase.seeReleaseId) {
    if (!(await hasVerifiedMarket(purchase.fanId))) {
      refuse("The buyer's country is still not confirmed for this release");
    }
    if (!(await canSellRelease(purchase.seeReleaseId, purchase.artistId, purchase.itemId))) {
      refuse('This release is still paused or off sale');
    }
  }

  const complete = async (tx: Prisma.TransactionClient) => {
    // A buyer can have two held orders for one drop. Only one of them may become a sale.
    const key = JSON.stringify(['held-order', purchase.fanId, purchase.itemId]);
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const owned = await tx.purchases.findFirst({
      where: {
        fanId: purchase.fanId,
        itemType: purchase.itemType,
        itemId: purchase.itemId,
        status: PURCHASE_STATUS.PAID,
      },
      select: { id: true },
    });
    if (owned) refuse('The buyer already owns this from another order, so refund this one');
    // Content an admin took down can't be opened, so it can't be delivered.
    const removed = await tx.content.findFirst({
      where: { status: 'REJECTED', drop_content: { some: { dropId: purchase.itemId } } },
      select: { id: true },
    });
    if (removed) refuse('This drop was taken down, so refund the payment');
    const moved = await tx.purchases.updateMany({
      where: { id: purchase.id, status: PURCHASE_STATUS.REVIEW },
      data: { status: PURCHASE_STATUS.PAID, reviewReason: null },
    });
    if (moved.count !== 1) refuse('This payment is no longer waiting for a decision');
    // The order is locked now. A refund made before this read shows up in it; the webhook of a
    // later one waits for the lock and then finds a paid order.
    checkPayment(
      await stripe.paymentIntents.retrieve(
        purchase.stripePaymentIntentId,
        { expand: ['latest_charge'] },
        { stripeAccount: purchase.stripeAccountId }
      ),
      purchase
    );
    // Same lock order as a normal payment: order, month, drop, artist.
    if (purchase.seeReleaseId) {
      if (!purchase.paidAt) refuse('This payment has no date');
      await recordPaidDrop(tx, {
        releaseId: purchase.seeReleaseId,
        purchaseId: purchase.id,
        paymentIntentId: purchase.stripePaymentIntentId,
        paidAt: purchase.paidAt!,
        amountMinor,
        platformFeeMinor: cents(purchase.platformFee),
        currency: purchase.currency,
      });
    }
    // The checkout gave its unit back when the payment was held, so take a free one.
    if (!(await confirmDropUnit(purchase.itemId, false, tx))) {
      refuse('This drop is sold out, so refund the payment');
    }
    // A company's sale is the company's money, not the artist's.
    if (!purchase.sellerCompanyId) {
      await tx.artists.update({
        where: { userId: purchase.artistId },
        data: { totalEarnings: { increment: (amountMinor - cents(purchase.platformFee)) / 100 } },
      });
    }
  };
  await prisma.$transaction(complete, { maxWait: 10_000, timeout: 30_000 });

  logger.securityEvent('admin_payment_completed', 'medium', { adminUserId: adminId, purchaseId });
  await emitMarketingEvent({
    type: purchaseEventType(purchase.itemType),
    artistId: purchase.artistId,
    fanId: purchase.fanId,
    data: {
      purchaseId: purchase.id,
      itemType: purchase.itemType,
      itemId: purchase.itemId,
      title: purchase.title,
      amount: purchase.amount.toString(),
      currency: purchase.currency,
    },
  });
}

/**
 * Send all the money back, with Streetlight's fee. Stripe's charge.refunded then moves the
 * order to REFUNDED, so the order never says refunded before Stripe does.
 */
export async function refundHeldPayment(purchaseId: string, adminId: string): Promise<void> {
  const purchase = await heldPurchase(purchaseId);
  try {
    await stripe.refunds.create(
      {
        payment_intent: purchase.stripePaymentIntentId,
        // Stripe refuses this flag on a payment that carried no fee.
        ...(Number(purchase.platformFee) > 0 ? { refund_application_fee: true } : {}),
        metadata: { purchaseId, reason: 'payment_review' },
      },
      {
        stripeAccount: purchase.stripeAccountId,
        idempotencyKey: `payment-review-refund-${purchaseId}`,
      }
    );
  } catch (error) {
    if ((error as { code?: string }).code === 'charge_already_refunded') {
      refuse('Stripe already refunded this payment. It will leave this list shortly');
    }
    throw error;
  }
  logger.securityEvent('admin_payment_refunded', 'medium', { adminUserId: adminId, purchaseId });
}
