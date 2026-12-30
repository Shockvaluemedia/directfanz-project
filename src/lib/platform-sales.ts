import { prisma } from '@/lib/prisma';

/**
 * What fans have paid, in dollars, before fees: paid membership invoices plus
 * paid one-time purchases. Refunded and unsettled orders do not count.
 */
export async function getPlatformSales(since?: Date): Promise<number> {
  const where = { status: 'PAID', ...(since ? { paidAt: { gte: since } } : {}) };
  const [invoices, purchases] = await Promise.all([
    prisma.invoices.aggregate({ where, _sum: { amount: true } }),
    prisma.purchases.aggregate({ where, _sum: { amount: true } }),
  ]);
  return Number(invoices._sum.amount ?? 0) + Number(purchases._sum.amount ?? 0);
}
