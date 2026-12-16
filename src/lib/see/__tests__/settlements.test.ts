jest.mock('@/lib/logger', () => ({ logger: { warn: jest.fn() } }));

import type { PrismaClient, see_sales_ledger } from '@prisma/client';
import { createSeeEvent, newSeeId, SEE_SIGNATURE_HEADER, verifySeeSignature } from '../contracts';
import { sendStoredSeeEvent } from '../publisher';
import { reviewSalesPeriod, sendSalesPeriod, summarizeSettlements } from '../settlements';

const scope = {
  tenantRef: 'ten_' + newSeeId('event').slice(4),
  recordingId: newSeeId('recording'),
  month: '2026-11',
};
const now = new Date('2026-12-01T00:00:00Z');

function entry(id: string, refundedMinor = 0, processorFeeMinor = 0): see_sales_ledger {
  const transaction = {
    purchaseId: id, amountMinor: 110, refundedMinor, platformFeeMinor: 10,
    paymentIntentId: 'pi_' + id, currency: 'USD', evidenceId: 'txn_' + id + '_' + refundedMinor,
  };
  return {
    ...scope, ...transaction, observedAt: now,
    evidence: { ...transaction, retainedTaxMinor: 0, processorFeeMinor, platformReversedMinor: 0 },
  };
}

describe('SEE sales settlement', () => {
  it('exports only aggregate facts and the regression amount from 1,000 paid drops', () => {
    const rows = Array.from({ length: 1000 }, (_, i) => entry(String(i)));
    const summary = summarizeSettlements(scope, rows, now);
    expect(summary.payload).toEqual({
      see_asset_id: scope.recordingId, period_start: '2026-11-01', period_end: '2026-11-30',
      currency: 'USD', units: 1000, gross_minor: 110000, fees_minor: 10000, net_minor: 100000,
    });
    expect(summary.evidenceIds).toHaveLength(1000);
  });

  it('counts cumulative partial and full refunds once and handles actual net fees and tax', () => {
    const partial = entry('a', 30, 4);
    partial.evidence = { ...partial.evidence as object, retainedTaxMinor: 5, platformReversedMinor: 2 };
    const rows = [partial, entry('b', 110, 1), entry('a', 10), entry('a'), partial, entry('b')];
    const summary = summarizeSettlements(scope, rows, now);
    expect(summary.payload).toMatchObject({ units: 1, gross_minor: 75, fees_minor: 23, net_minor: 52 });
    expect(summary.evidenceIds).toEqual(['txn_a_30', 'txn_b_110']);
  });

  it('holds close for missing, mismatched or invalid evidence and periods still in progress', () => {
    const paid = entry('unsettled');
    const refund = { ...entry('unsettled', 50), evidenceId: null, evidence: null };
    expect(() => summarizeSettlements(scope, [paid, refund], now)).toThrow('missing settlement');
    expect(() => summarizeSettlements(scope, [{ ...paid, amountMinor: 120 }], now)).toThrow('does not match');
    expect(() => summarizeSettlements(scope, [paid], new Date('2026-11-30T23:59:59Z'))).toThrow('still open');
    expect(() => summarizeSettlements(scope, [], now)).toThrow('No sales');
  });

  it('previews complete Rights replacement values without exposing payment data or mutating a hold', async () => {
    const paid = entry('local-only-order');
    const rows = [paid];
    const { payload } = summarizeSettlements(scope, rows, now);
    const built = createSeeEvent('sale.period_totals@1', 'directfanz', payload, now, { tenantRef: scope.tenantRef });
    if (!built.ok) throw new Error('Failed synthetic fixture');
    const eventId = built.value.event_id;
    const body = JSON.stringify(built.value);
    const period = { ...scope, body, reviewAt: now, sentAt: now as Date | null };
    const tx = {
      see_sales_periods: { findUniqueOrThrow: async () => period },
      see_sales_ledger: { findMany: async () => rows },
      purchases: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const db = {
      $transaction: (read: (client: typeof tx) => unknown) => read(tx),
    } as unknown as PrismaClient;
    jest.useFakeTimers().setSystemTime(now);
    try {
      expect((await reviewSalesPeriod(db, eventId)).correction).toBeNull();
      rows.push({ ...entry(paid.purchaseId, 20), evidenceId: null, evidence: null });
      await expect(reviewSalesPeriod(db, eventId)).rejects.toThrow('missing settlement');
      rows[1] = entry(paid.purchaseId, 20);
      tx.purchases.findFirst.mockResolvedValueOnce({ id: 'unresolved' });
      await expect(reviewSalesPeriod(db, eventId)).rejects.toThrow('unresolved payment');
      const preview = await reviewSalesPeriod(db, eventId);
      expect(preview.original).toEqual(payload);
      expect(preview.correction).toEqual({
        units: 1, net_minor: '80', reason: expect.stringContaining(eventId),
      });
      expect(JSON.stringify(preview)).not.toContain(paid.purchaseId);
      expect(period).toEqual({ ...scope, body, reviewAt: now, sentAt: now });
      period.sentAt = null;
      expect((await reviewSalesPeriod(db, eventId)).correction).toBeNull();
      await expect(reviewSalesPeriod(db, newSeeId('event'))).rejects.toThrow('Frozen event');
    } finally {
      jest.useRealTimers();
    }
  });

  it('transmits the same event ID, timestamp and bytes after a lost response', async () => {
    const { payload } = summarizeSettlements(scope, [entry('a')], now);
    const built = createSeeEvent('sale.period_totals@1', 'directfanz', payload, now, { tenantRef: scope.tenantRef });
    if (!built.ok) throw new Error('Failed synthetic fixture');
    const body = JSON.stringify(built.value);
    const keys = ['SEE_INTEGRATION_ENABLED', 'SEE_EVENT_SIGNING_SECRETS', 'SEE_API_ORIGIN'];
    const saved = keys.map(key => process.env[key]);
    try {
      process.env.SEE_INTEGRATION_ENABLED = 'true';
      process.env.SEE_EVENT_SIGNING_SECRETS = 'synthetic-local-signature-test-only';
      process.env.SEE_API_ORIGIN = 'https://see.example.test';
      const fetchImpl = jest.fn()
        .mockRejectedValueOnce(new Error('lost response'))
        .mockResolvedValueOnce({ status: 200, ok: true, json: async () => ({ event_id: built.value.event_id, duplicate: true }) });
      expect(await sendStoredSeeEvent(body, { fetchImpl })).toEqual({ sent: false, reason: 'network_error' });
      expect(await sendStoredSeeEvent(body, { fetchImpl })).toEqual({ sent: true, event_id: built.value.event_id });
      expect(fetchImpl.mock.calls.map(([, init]) => init.body)).toEqual([body, body]);
    } finally {
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  });

  it('sends closed period totals through the publisher and stays unsent while the flag is off', async () => {
    const { payload } = summarizeSettlements(scope, [entry('a')], now);
    const built = createSeeEvent('sale.period_totals@1', 'directfanz', payload, now, { tenantRef: scope.tenantRef });
    if (!built.ok) throw new Error('Failed synthetic fixture');
    const body = JSON.stringify(built.value);
    const row = {
      eventId: built.value.event_id,
      body,
      sentAt: null as Date | null,
      reviewAt: null as Date | null,
      leaseUntil: null as Date | null,
      attempts: 0,
      lastError: null as string | null,
    };
    const db = {
      see_sales_periods: {
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (where.eventId !== row.eventId) return { count: 0 };
          if (where.sentAt === null && row.sentAt) return { count: 0 };
          if (where.reviewAt === null && row.reviewAt) return { count: 0 };
          if (
            where.leaseUntil instanceof Date &&
            row.leaseUntil?.getTime() !== where.leaseUntil.getTime()
          ) {
            return { count: 0 };
          }
          if (where.OR && row.leaseUntil && row.leaseUntil.getTime() > Date.now()) return { count: 0 };
          const attempts = data.attempts as { increment?: number } | undefined;
          if (attempts?.increment) row.attempts += attempts.increment;
          if ('leaseUntil' in data) row.leaseUntil = data.leaseUntil as Date | null;
          if ('sentAt' in data) row.sentAt = data.sentAt as Date | null;
          if ('lastError' in data) row.lastError = data.lastError as string | null;
          if ('reviewAt' in data && data.reviewAt !== undefined) row.reviewAt = data.reviewAt as Date;
          return { count: 1 };
        },
        findUniqueOrThrow: async () => ({ ...row }),
      },
    } as unknown as PrismaClient;
    const keys = ['SEE_INTEGRATION_ENABLED', 'SEE_EVENT_SIGNING_SECRETS', 'SEE_API_ORIGIN'];
    const saved = keys.map(key => process.env[key]);
    const fetchImpl = jest.fn();
    try {
      delete process.env.SEE_INTEGRATION_ENABLED;
      expect(await sendSalesPeriod(db, row.eventId, { fetchImpl })).toBe('retry');
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(row.sentAt).toBeNull();
      expect(row.lastError).toBe('disabled');

      process.env.SEE_INTEGRATION_ENABLED = 'true';
      process.env.SEE_EVENT_SIGNING_SECRETS = 'synthetic-local-signature-test-only';
      process.env.SEE_API_ORIGIN = 'https://see.example.test';
      fetchImpl.mockResolvedValue({
        status: 202,
        ok: true,
        json: async () => ({ received: true, event_id: row.eventId }),
      });
      expect(await sendSalesPeriod(db, row.eventId, { fetchImpl })).toBe('sent');
      expect(row.sentAt).toBeInstanceOf(Date);
      const [url, init] = fetchImpl.mock.calls[0];
      expect(url).toBe('https://see.example.test/events/v1');
      expect(init.body).toBe(body);
      expect(
        await verifySeeSignature(
          ['synthetic-local-signature-test-only'],
          body,
          init.headers[SEE_SIGNATURE_HEADER]
        )
      ).toBe(true);
    } finally {
      keys.forEach((key, i) => {
        if (saved[i] === undefined) delete process.env[key];
        else process.env[key] = saved[i];
      });
    }
  });
});
