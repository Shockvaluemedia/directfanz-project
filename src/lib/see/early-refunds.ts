import type { Prisma } from '@prisma/client';
import type Stripe from 'stripe';

type Intent = { stripeAccountId: string; paymentIntentId: string };

// No purchase may be bound to this intent yet. Both callback paths must serialize
// before inspecting the missing binding, not just when they find a purchase row.
async function lockIntent(tx: Prisma.TransactionClient, intent: Intent) {
  const key = JSON.stringify(['see-refund', intent.stripeAccountId, intent.paymentIntentId]);
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export function checkRefundAmount(refundedMinor: number, isFull: boolean, amountMinor: number) {
  if (
    !Number.isSafeInteger(refundedMinor) ||
    refundedMinor <= 0 ||
    refundedMinor > amountMinor ||
    isFull !== (refundedMinor === amountMinor)
  ) {
    throw new Error('Refund does not match the purchase amount');
  }
}

/** Called only after an intent lookup missed. A concurrent payment may have just won. */
export async function holdEarlyRefund(
  tx: Prisma.TransactionClient,
  intent: Intent,
  charge: Stripe.Charge
) {
  await lockIntent(tx, intent);
  const bound = await tx.purchases.findUnique({
    where: { stripePaymentIntentId: intent.paymentIntentId },
  });
  if (bound) return bound;

  // Do not collect unrelated charges. Older notifications may lack purchase metadata.
  const purchaseId = charge.metadata?.purchaseId || null;
  const candidate = await tx.purchases.findFirst({
    where: {
      ...(purchaseId ? { id: purchaseId } : {}),
      stripeAccountId: intent.stripeAccountId,
      stripePaymentIntentId: null,
      seeReleaseId: { not: null },
    },
    select: { id: true },
  });
  if (!candidate) return null;

  const refundedMinor = charge.amount_refunded;
  if (!Number.isSafeInteger(refundedMinor) || refundedMinor <= 0) {
    throw new Error('Missing cumulative refund amount');
  }
  const where = { stripeAccountId_paymentIntentId: intent };
  const previous = await tx.see_early_refunds.findUnique({ where });
  if (previous?.purchaseId && purchaseId && previous.purchaseId !== purchaseId) {
    throw new Error('Conflicting purchase references on refund');
  }
  if (!previous || refundedMinor > previous.refundedMinor) {
    const data = { refundedMinor, isFull: charge.refunded, purchaseId: previous?.purchaseId ?? purchaseId };
    await tx.see_early_refunds.upsert({ where, create: { ...intent, ...data }, update: data });
  }
  return null;
}

/** A failed payment transaction rolls back the match as well as the financial changes. */
export async function matchEarlyRefund(
  tx: Prisma.TransactionClient,
  order: { id: string; stripeAccountId: string },
  paymentIntentId: string | null,
  amountMinor: number
) {
  if (!paymentIntentId) return null;
  const intent = { stripeAccountId: order.stripeAccountId, paymentIntentId };
  await lockIntent(tx, intent);
  const where = { stripeAccountId_paymentIntentId: intent };
  const receipt = await tx.see_early_refunds.findUnique({ where });
  if (!receipt || receipt.matchedAt) return null;
  if (receipt.purchaseId && receipt.purchaseId !== order.id) {
    throw new Error('Refund references a different purchase');
  }
  checkRefundAmount(receipt.refundedMinor, receipt.isFull, amountMinor);
  return tx.see_early_refunds.update({
    where,
    data: { purchaseId: order.id, matchedAt: new Date() },
  });
}
