import type { Prisma, PrismaClient, see_sales_ledger } from '@prisma/client';
import { z } from 'zod';
import { createSeeEvent, isSeeId, validateSeeEvent, type SeeEventPayloads } from './contracts';
import { sendStoredSeeEvent, type PublishSeeEventOptions } from './publisher';

type Scope = { tenantRef: string; recordingId: string; month: string };
type PaidDrop = {
  purchaseId: string;
  releaseId: string;
  paymentIntentId: string | null;
  paidAt: Date;
  currency: string;
  amountMinor: number;
  platformFeeMinor: number;
};

// All cents below come from the connected account's reconciled transaction report.
// A refund observation needs fresh balance evidence, including any fee reversals.
const cents = z.number().int().nonnegative().max(2_147_483_647);
const evidenceSchema = z.object({
  purchaseId: z.string().min(1).max(128),
  paymentIntentId: z.string().min(1).max(128),
  evidenceId: z.string().min(1).max(128),
  currency: z.literal('USD'),
  amountMinor: cents,
  refundedMinor: cents,
  retainedTaxMinor: cents,
  processorFeeMinor: cents,
  platformFeeMinor: cents,
  platformReversedMinor: cents,
}).strict();
export type SettlementEvidence = z.infer<typeof evidenceSchema>;

function scopeOf(entry: Scope): Scope {
  return { tenantRef: entry.tenantRef, recordingId: entry.recordingId, month: entry.month };
}

// Lock even a period that has no snapshot yet. Payment and close must agree on
// whether a newly committed ledger entry belongs in the manifest or in review.
async function lockPeriod(tx: Prisma.TransactionClient, scope: Scope) {
  const key = JSON.stringify(scopeOf(scope));
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

async function flagClosedPeriod(tx: Prisma.TransactionClient, scope: Scope) {
  await tx.see_sales_periods.updateMany({
    where: { ...scopeOf(scope), reviewAt: null },
    data: { reviewAt: new Date(), lastError: 'late_adjustment' },
  });
}

/** Called inside the paid transition, including delayed successful checkouts. */
export async function recordPaidDrop(tx: Prisma.TransactionClient, input: PaidDrop) {
  const { releaseId, paidAt, paymentIntentId, currency, ...amounts } = input;
  if (!paymentIntentId || currency.toUpperCase() !== 'USD') {
    throw new Error('Missing payment reference or unsupported pilot currency');
  }
  const release = await tx.see_releases.findUniqueOrThrow({ where: { releaseId } });
  const scope = {
    tenantRef: release.tenantRef,
    recordingId: release.recordingId,
    month: paidAt.toISOString().slice(0, 7),
  };
  await lockPeriod(tx, scope);
  await tx.see_sales_ledger.create({
    data: { ...scope, ...amounts, paymentIntentId, currency: 'USD', refundedMinor: 0 },
  });
  await flagClosedPeriod(tx, scope);
}

/**
 * Called when a pilot payment enters review. Takes the period lock so the review
 * can't race the month's close, and holds an already-closed period so its frozen
 * totals aren't sent while the payment is unresolved.
 */
export async function holdPeriodForReview(
  tx: Prisma.TransactionClient,
  releaseId: string,
  paidAt: Date
) {
  const release = await tx.see_releases.findUniqueOrThrow({ where: { releaseId } });
  const scope = {
    tenantRef: release.tenantRef,
    recordingId: release.recordingId,
    month: paidAt.toISOString().slice(0, 7),
  };
  await lockPeriod(tx, scope);
  await flagClosedPeriod(tx, scope);
}

/** Stripe charge.amount_refunded is cumulative. Ignore older and repeated notifications. */
export async function recordRefund(tx: Prisma.TransactionClient, purchaseId: string, refundedMinor: number) {
  const original = await tx.see_sales_ledger.findUniqueOrThrow({
    where: { purchaseId_refundedMinor: { purchaseId, refundedMinor: 0 } },
  });
  if (!Number.isSafeInteger(refundedMinor) || refundedMinor <= 0 || refundedMinor > original.amountMinor) {
    throw new Error('Invalid cumulative refund amount');
  }
  await lockPeriod(tx, original);
  const latest = await tx.see_sales_ledger.findFirstOrThrow({
    where: { purchaseId }, orderBy: { refundedMinor: 'desc' },
  });
  if (latest.refundedMinor >= refundedMinor) return;
  const { amountMinor, platformFeeMinor, currency, paymentIntentId } = original;
  await tx.see_sales_ledger.create({
    data: {
      ...scopeOf(original), purchaseId, refundedMinor, amountMinor, platformFeeMinor,
      currency, paymentIntentId,
    },
  });
  await flagClosedPeriod(tx, original);
}

function verifyEvidence(row: see_sales_ledger, evidence: SettlementEvidence) {
  if (
    evidence.purchaseId !== row.purchaseId ||
    evidence.paymentIntentId !== row.paymentIntentId ||
    evidence.currency !== row.currency ||
    evidence.amountMinor !== row.amountMinor ||
    evidence.refundedMinor !== row.refundedMinor ||
    evidence.platformFeeMinor !== row.platformFeeMinor ||
    evidence.platformReversedMinor > row.platformFeeMinor ||
    evidence.retainedTaxMinor > row.amountMinor - row.refundedMinor
  ) throw new Error('Settlement does not match the recorded transaction');
}

/** Import a trusted balance report, preserving each observation once. */
export async function recordSettlement(db: PrismaClient, input: SettlementEvidence) {
  const evidence = evidenceSchema.parse(input);
  const { purchaseId, refundedMinor, evidenceId } = evidence;
  const where = { purchaseId_refundedMinor: { purchaseId, refundedMinor } };
  return db.$transaction(async tx => {
    const row = await tx.see_sales_ledger.findUniqueOrThrow({ where });
    verifyEvidence(row, evidence);
    await lockPeriod(tx, row);
    const applied = await tx.see_sales_ledger.updateMany({
      where: { purchaseId, refundedMinor, evidenceId: null },
      data: { evidenceId, evidence },
    });
    if (applied.count === 1) return 'applied';
    const current = await tx.see_sales_ledger.findUniqueOrThrow({ where });
    if (JSON.stringify(evidenceSchema.parse(current.evidence)) === JSON.stringify(evidence)) return 'duplicate';
    throw new Error('Conflicting settlement evidence requires review');
  });
}

type Totals = SeeEventPayloads['sale.period_totals@1'];

export function summarizeSettlements(
  scope: Scope, rows: see_sales_ledger[], now = new Date()
): { payload: Totals; evidenceIds: string[] } {
  if (!isSeeId(scope.recordingId, 'recording') || !/^\d{4}-(0[1-9]|1[0-2])$/.test(scope.month)) {
    throw new Error('A recording ID and UTC month are required');
  }
  const periodStart = scope.month + '-01';
  const end = new Date(periodStart + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1);
  if (now < end) throw new Error('Period is still open');
  end.setUTCDate(0);

  // Keep the maximum cumulative refund per paid purchase, irrespective of arrival order.
  const latest = new Map<string, see_sales_ledger>();
  for (const row of rows) {
    const previous = latest.get(row.purchaseId);
    if (!previous || row.refundedMinor > previous.refundedMinor) latest.set(row.purchaseId, row);
  }
  if (!latest.size) throw new Error('No sales for this recording and period');

  let gross = 0;
  let fees = 0;
  let units = 0;
  const evidenceIds: string[] = [];
  for (const row of latest.values()) {
    if (!row.evidenceId) throw new Error('Close held for missing settlement evidence');
    const evidence = evidenceSchema.parse(row.evidence);
    if (
      evidence.evidenceId !== row.evidenceId ||
      row.tenantRef !== scope.tenantRef ||
      row.recordingId !== scope.recordingId ||
      row.month !== scope.month
    ) throw new Error('Sales row belongs to another scope or has invalid evidence');
    verifyEvidence(row, evidence);
    gross += row.amountMinor - row.refundedMinor - evidence.retainedTaxMinor;
    fees += row.platformFeeMinor - evidence.platformReversedMinor + evidence.processorFeeMinor;
    if (row.refundedMinor < row.amountMinor) units++;
    evidenceIds.push(row.evidenceId);
  }
  return {
    payload: {
      see_asset_id: scope.recordingId, period_start: periodStart,
      period_end: end.toISOString().slice(0, 10), currency: 'USD',
      units, gross_minor: gross, fees_minor: fees, net_minor: gross - fees,
    },
    evidenceIds,
  };
}

async function assertNoHeldOrders(tx: Prisma.TransactionClient, scope: Scope, start: string) {
  const nextMonth = new Date(start + 'T00:00:00Z');
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const review = await tx.purchases.findFirst({
    where: {
      status: 'REVIEW',
      seeRelease: { tenantRef: scope.tenantRef, recordingId: scope.recordingId },
      paidAt: { gte: new Date(start + 'T00:00:00Z'), lt: nextMonth },
    },
    select: { id: true },
  });
  if (review) throw new Error('Close held for an unresolved payment');
}

/** Read one consistent view of the frozen export and updated ledger. Never publish or clear a hold. */
export async function reviewSalesPeriod(db: PrismaClient, eventId: string) {
  return db.$transaction(async tx => {
    const period = await tx.see_sales_periods.findUniqueOrThrow({ where: { eventId } });
    if (!period.reviewAt) throw new Error('Period is not held for review');
    const scope = scopeOf(period);
    const entries = await tx.see_sales_ledger.findMany({ where: scope });
    const { payload: proposed } = summarizeSettlements(scope, entries);
    await assertNoHeldOrders(tx, scope, proposed.period_start);
    const frozen = validateSeeEvent(JSON.parse(period.body));
    if (
      !frozen.ok || frozen.value.event_id !== eventId ||
      frozen.value.type !== 'sale.period_totals' || frozen.value.version !== 1 ||
      frozen.value.source_app !== 'directfanz' || frozen.value.tenant_ref !== scope.tenantRef ||
      frozen.value.payload.see_asset_id !== proposed.see_asset_id ||
      frozen.value.payload.period_start !== proposed.period_start ||
      frozen.value.payload.period_end !== proposed.period_end ||
      frozen.value.payload.currency !== proposed.currency
    ) throw new Error('Frozen event does not match this sales period');
    const original = frozen.value.payload;
    const changed = original.units !== proposed.units || original.net_minor !== proposed.net_minor;
    // Rights requires the complete replacement, never the delta. The operator
    // must establish a corresponding active payer sale and obtain approval.
    const correction = changed && period.sentAt ? {
      units: proposed.units,
      net_minor: String(proposed.net_minor),
      reason: 'Reconciled DirectFanz settlement adjustment to ' + eventId,
    } : null;
    return { eventId, tenantRef: scope.tenantRef, original, proposed, correction };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function closeSalesPeriod(db: PrismaClient, scope: Scope) {
  return db.$transaction(async tx => {
    await lockPeriod(tx, scope);
    const existing = await tx.see_sales_periods.findUnique({
      where: { tenantRef_recordingId_month: scopeOf(scope) },
    });
    if (existing) return existing;
    const entries = await tx.see_sales_ledger.findMany({
      where: scopeOf(scope), orderBy: { purchaseId: 'asc' },
    });
    const { payload, evidenceIds } = summarizeSettlements(scope, entries);
    await assertNoHeldOrders(tx, scope, payload.period_start);
    const built = createSeeEvent('sale.period_totals@1', 'directfanz', payload, new Date(), {
      tenantRef: scope.tenantRef,
    });
    if (!built.ok) throw new Error('Invalid sales period: ' + built.reasons.join(' '));
    return tx.see_sales_periods.create({
      data: {
        ...scopeOf(scope), eventId: built.value.event_id, body: JSON.stringify(built.value), evidenceIds,
      },
    });
  });
}

/** Durable delivery claim. Recover crashed attempts after the lease, always with the same body. */
export async function sendSalesPeriod(
  db: PrismaClient, eventId: string, options: Pick<PublishSeeEventOptions, 'fetchImpl'> = {}
) {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + 60_000);
  const claim = await db.see_sales_periods.updateMany({
    where: { eventId, sentAt: null, reviewAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    data: { leaseUntil, attempts: { increment: 1 } },
  });
  const row = await db.see_sales_periods.findUniqueOrThrow({ where: { eventId } });
  if (!claim.count || row.reviewAt) {
    if (row.reviewAt) return 'review';
    return row.sentAt ? 'sent' : 'busy';
  }
  const result = await sendStoredSeeEvent(row.body, options);
  const retryable = !result.sent && /^(network_error|timeout|invalid_receipt|disabled|http_(408|429|5\d\d))$/.test(result.reason);
  const delivered = new Date();
  await db.see_sales_periods.updateMany({
    where: { eventId, leaseUntil },
    data: {
      leaseUntil: null, lastError: result.sent ? null : result.reason,
      sentAt: result.sent ? delivered : null,
      reviewAt: !result.sent && !retryable ? delivered : undefined,
    },
  });
  const updated = await db.see_sales_periods.findUniqueOrThrow({ where: { eventId } });
  if (updated.reviewAt) return 'review';
  return updated.sentAt ? 'sent' : 'retry';
}
