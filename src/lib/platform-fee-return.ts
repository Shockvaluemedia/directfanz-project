import type Stripe from 'stripe';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

/**
 * Owner's rule (Dec 2026): when a sale is refunded, Streetlight gives back the same
 * share of its platform fee. Stripe never does this by itself, and refunds are also made
 * outside this app, so it runs on every charge.refunded.
 *
 * `amount_refunded` is cumulative, and so is the target here. A repeated or older
 * notification, or a refund that already returned the fee, therefore leaves nothing to do.
 * The seller still bears Stripe's own card fee, which Stripe keeps.
 */
export async function returnPlatformFee(charge: Stripe.Charge): Promise<void> {
  const feeId =
    typeof charge.application_fee === 'string'
      ? charge.application_fee
      : charge.application_fee?.id;
  if (!feeId || !(charge.amount > 0) || !(charge.amount_refunded > 0)) return;

  // Two refunds of one sale can arrive together. Read and top up the fee one at a time.
  await prisma.$transaction(
    async tx => {
      const key = JSON.stringify(['fee-return', feeId]);
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      // Application fees belong to the platform account, not the connected one.
      const fee = await stripe.applicationFees.retrieve(feeId);
      const share = Math.min(1, charge.amount_refunded / charge.amount);
      const target = charge.refunded ? fee.amount : Math.round(fee.amount * share);
      const due = target - fee.amount_refunded;
      if (due <= 0) return;
      await stripe.applicationFees.createRefund(
        feeId,
        { amount: due },
        { idempotencyKey: `fee-return-${feeId}-${fee.amount_refunded}-${target}` }
      );
    },
    { maxWait: 10_000, timeout: 30_000 }
  );
}
