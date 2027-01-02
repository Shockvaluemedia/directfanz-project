/**
 * Operator-only settlement import, period close and delivery. The process reads
 * DATABASE_URL from the operator's environment. Never pass payment data in argv.
 */
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import {
  closeSalesPeriod,
  recordSettlement,
  sendSalesPeriod,
  reviewSalesPeriod,
} from '../src/lib/see/settlements';

const db = new PrismaClient();
const [command, ...args] = process.argv.slice(2);

async function run() {
  if (command === 'record' && args.length === 0) {
    const evidence = JSON.parse(readFileSync(0, 'utf8'));
    console.log(await recordSettlement(db, evidence));
    return;
  }
  if (command === 'close' && args.length === 3) {
    const [tenantRef, recordingId, month] = args;
    const period = await closeSalesPeriod(db, { tenantRef, recordingId, month });
    console.log(JSON.stringify({ eventId: period.eventId, review: !!period.reviewAt }));
    if (period.reviewAt) process.exitCode = 1;
    return;
  }
  if (command === 'send' && args.length === 1) {
    const outcome = await sendSalesPeriod(db, args[0]);
    console.log(outcome);
    if (outcome !== 'sent') process.exitCode = 1;
    return;
  }
  if (command === 'review' && args.length === 1) {
    console.log(JSON.stringify(await reviewSalesPeriod(db, args[0])));
    return;
  }
  if (command === 'pending' && args.length === 0) {
    const pending = await db.see_sales_periods.findMany({
      where: { OR: [{ sentAt: null }, { reviewAt: { not: null } }] },
      select: { eventId: true, month: true, attempts: true, lastError: true, reviewAt: true },
      orderBy: { createdAt: 'asc' },
    });
    console.log(JSON.stringify(pending));
    return;
  }
  console.error('Use record < report.json, close TENANT RECORDING YYYY-MM, send EVENT_ID, review EVENT_ID, or pending');
  process.exitCode = 2;
}

run().catch(error => {
  // Database exceptions can include payment references. Never log the raw query or input.
  console.error('Settlement command failed.', error instanceof Error && error.constructor === Error
    ? error.message : 'Check the database, input, settlement evidence and period.');
  process.exitCode = 1;
}).finally(() => db.$disconnect());
