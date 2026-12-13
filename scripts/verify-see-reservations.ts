// NODE_ENV=test node --import tsx scripts/verify-see-reservations.ts
// Use a fresh, migrated local DATABASE_URL. Only synthetic rows are added.
// Checkout provider calls are stubbed. No wall-clock sleeps or remote services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { confirmDropUnit, getDropAvailability, reserveDropUnit } from '@/lib/drops';
import { prisma } from '@/lib/prisma';
import {
  createPurchaseCheckout,
  handlePurchaseCheckoutExpired,
  handlePurchaseCheckoutPaid,
  handlePurchaseChargeRefunded,
  hasPaidPurchase,
  PurchaseError,
} from '@/lib/purchases';
import { stripe } from '@/lib/stripe';

const artistId = randomUUID();
const account = 'acct_' + randomUUID();
const offer = { artistId, title: 'Synthetic single', price: 10, status: 'PUBLISHED' };

async function zoneCases(zone: string) {
  await prisma.$transaction(async tx => {
    const [clock] = await tx.$queryRaw<{ zone: string; instant: Date }[]>`
      SELECT set_config('TimeZone', ${zone}, true) AS zone,
             date_trunc('milliseconds', transaction_timestamp()) AS instant
    `;
    assert.equal(clock.zone, zone);
    // PostgreSQL NOW() is stable throughout this transaction, including the
    // conditional UPDATE. Compute fixtures from the absolute instant in JS.
    const at = (ms: number) => new Date(clock.instant.getTime() + ms);
    const cases: [string, number, number | null, number | null, boolean, boolean][] = [
      // label, start offset, end offset, presale offset, member, expected hold
      ['before opening', 1, null, null, false, false],
      ['at opening', 0, null, null, false, true],
      ['before expiry', -10, 1, null, false, true],
      ['at expiry', -10, 0, null, false, false],
      ['after expiry', -10, -1, null, false, false],
      ['before presale', 10, null, 1, true, false],
      ['member at presale', 10, null, 0, true, true],
      ['nonmember at presale', 10, null, 0, false, false],
    ];
    for (const [label, starts, ends, presale, member, allowed] of cases) {
      const drop = await tx.drops.create({
        data: {
          ...offer, id: randomUUID(), startsAt: at(starts),
          endsAt: ends === null ? null : at(ends),
          presaleStartsAt: presale === null ? null : at(presale),
        },
      });
      const availability = getDropAvailability(drop, clock.instant);
      assert.equal(availability === 'on_sale' || (member && availability === 'presale'), allowed, label);
      assert.equal(await reserveDropUnit(drop.id, member, undefined, tx), allowed, zone + ' ' + label);
      const row = await tx.drops.findUniqueOrThrow({ where: { id: drop.id } });
      assert.equal(row.reservedCount, Number(allowed), label);
      if (!allowed) assert.equal(row.updatedAt.getTime(), drop.updatedAt.getTime(), label);
    }

    // Both sides of Chicago's spring gap and autumn fold, plus the two
    // different instants that display as the same 01:30 local time.
    for (const iso of [
      '2024-03-10T07:59:59.999Z', '2024-03-10T08:00:00.000Z',
      '2024-11-03T06:59:59.999Z', '2024-11-03T07:00:00.000Z',
      '2024-11-03T06:30:00.000Z', '2024-11-03T07:30:00.000Z',
    ]) {
      const drop = await tx.drops.create({
        data: { ...offer, id: randomUUID(), startsAt: at(-86400000), updatedAt: new Date(iso) },
      });
      const { id, updatedAt } = drop;
      assert.equal(updatedAt.toISOString(), iso);
      const stale = new Date(updatedAt.getTime() + (iso.includes('T07:30') ? -1 : 1) * 3600000);
      assert.equal(await reserveDropUnit(id, false, stale, tx), false, zone + ' stale ' + iso);
      assert.equal(await reserveDropUnit(id, false, updatedAt, tx), true, zone + ' ' + iso);
      const current = await tx.drops.findUniqueOrThrow({ where: { id } });
      assert.equal(current.updatedAt.getTime(), clock.instant.getTime(), zone + ' UTC write');
      assert.equal(await reserveDropUnit(id, false, updatedAt, tx), false, 'old offer cannot replay');
      assert.equal(await reserveDropUnit(id, false, current.updatedAt, tx), true, 'no capacity limit');
      assert.equal(await reserveDropUnit(id, false, current.updatedAt, tx), false, 'same-tick replay');
      await confirmDropUnit(id, true, tx);
      const confirmed = await tx.drops.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([confirmed.soldCount, confirmed.reservedCount], [1, 1]);
      assert(confirmed.updatedAt > current.updatedAt, zone + ' confirmation version must advance');
    }
  }, { timeout: 30000 });
  console.log('PASS', zone, 'UTC window boundaries, DST versions and stale retries');
}

async function competition() {
  const fans = Array.from({ length: 6 }, () => ({
    id: randomUUID(), displayName: 'Synthetic buyer', email: randomUUID() + '@example.test',
  }));
  await prisma.users.createMany({ data: fans.map(fan => ({ ...fan, updatedAt: new Date() })) });
  Object.assign(stripe.customers, { list: async () => ({ data: [{ id: 'cus_synthetic' }] }) });
  Object.assign(stripe.checkout.sessions, {
    create: async (params: Stripe.Checkout.SessionCreateParams) => ({
      id: 'cs_' + params.client_reference_id, url: 'https://checkout.example.test',
    }),
  });

  for (const limit of [1, 3, null]) {
    // Exercise actual checkout creation in parallel on ordinary drops. Mapped
    // orders also have version guards, covered separately in zoneCases.
    const soldCount = limit === 3 ? 1 : 0;
    const { id } = await prisma.drops.create({
      data: {
        ...offer, id: randomUUID(), quantityLimit: limit, soldCount, startsAt: new Date(0),
      },
    });
    const checkout = (fan: typeof fans[number]) =>
      createPurchaseCheckout({ fan, itemId: id, itemType: 'DROP', baseUrl: 'https://app.example.test' });
    const results = await Promise.allSettled(fans.map(checkout));
    const expected = limit === null ? fans.length : limit - soldCount;
    const orders: string[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled') orders.push(result.value.purchaseId);
      else {
        assert(result.reason instanceof PurchaseError, 'unexpected checkout failure');
        assert.equal(result.reason.message, 'This drop is sold out');
      }
    }
    assert.equal(orders.length, expected);
    const check = async (held: number, sold = soldCount) => {
      const row = await prisma.drops.findUniqueOrThrow({ where: { id } });
      assert.deepEqual([row.soldCount, row.reservedCount], [sold, held]);
      assert.equal(await prisma.purchases.count({ where: { itemId: id, status: 'PENDING' } }), held);
    };
    await check(expected);
    const purchaseId = orders[0];
    const expired = { id: 'cs_' + purchaseId, metadata: { purchaseId } } as Stripe.Checkout.Session;
    const expire = () => handlePurchaseCheckoutExpired(expired, account);
    await Promise.all([expire(), expire()]);
    await check(expected - 1);
    await checkout(fans[0]);
    await expire(); // A late duplicate must not release the replacement hold.
    await check(expected);
    // After expiry, the original payment can arrive once the last unit has
    // been reserved again. Never use another buyer's hold or credit twice.
    const intent = 'pi_' + randomUUID();
    const paid = { ...expired, payment_status: 'paid', payment_intent: intent, amount_total: 1000 };
    const pay = () => handlePurchaseCheckoutPaid(paid as Stripe.Checkout.Session, account);
    await Promise.all([pay(), pay()]);
    const order = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
    const available = limit === null;
    assert.equal(order.status, available ? 'PAID' : 'REVIEW', 'late payment must respect capacity');
    assert.equal(await hasPaidPurchase(order.fanId, 'DROP', id), available);
    const earnings = async () => Number((await prisma.artists.findUniqueOrThrow({
      where: { userId: artistId },
    })).totalEarnings);
    assert.equal(await earnings(), available ? 9 : 0);
    await check(expected, soldCount + Number(available));
    const refund = () => handlePurchaseChargeRefunded(
      { payment_intent: intent, refunded: true, amount_refunded: 1000 } as Stripe.Charge,
      account
    );
    await Promise.all([refund(), refund()]);
    assert.equal((await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } })).status, 'REFUNDED');
    assert.equal(await hasPaidPurchase(order.fanId, 'DROP', id), false);
    assert.equal(await earnings(), 0);
    await check(expected);
    console.log('PASS limit', limit, expected, 'of', fans.length, 'held, expiry and duplicate callbacks');
  }

  // Two different orders for the same artist and drop. Both mutations must
  // acquire the stock and earnings rows in the same order and commit once.
  const pair = await prisma.drops.create({
    data: { ...offer, id: randomUUID(), quantityLimit: 2, startsAt: new Date(0) },
  });
  const [first, second] = await Promise.all(fans.slice(0, 2).map(async fan => {
    const { purchaseId } = await createPurchaseCheckout({
      fan, itemId: pair.id, itemType: 'DROP', baseUrl: 'https://app.example.test',
    });
    const intent = 'pi_' + randomUUID();
    return {
      pay: () => handlePurchaseCheckoutPaid({
        id: 'cs_' + purchaseId, metadata: { purchaseId }, payment_status: 'paid',
        payment_intent: intent, amount_total: 1000,
      } as Stripe.Checkout.Session, account),
      refund: () => handlePurchaseChargeRefunded({
        payment_intent: intent, refunded: true, amount_refunded: 1000,
      } as Stripe.Charge, account),
    };
  }));
  const checkPair = async (sold: number) => {
    const row = await prisma.drops.findUniqueOrThrow({ where: { id: pair.id } });
    const artist = await prisma.artists.findUniqueOrThrow({ where: { userId: artistId } });
    assert.deepEqual([row.soldCount, row.reservedCount, Number(artist.totalEarnings)], [sold, 0, sold * 9]);
  };
  await first.pay();
  await Promise.all([first.refund(), second.pay(), first.refund(), second.pay()]);
  await checkPair(1);
  assert.equal(await hasPaidPurchase(fans[0].id, 'DROP', pair.id), false);
  assert.equal(await hasPaidPurchase(fans[1].id, 'DROP', pair.id), true);
  await second.refund();
  await checkPair(0);
  console.log('PASS simultaneous payment and reversal on separate orders');
}

async function main() {
  assert.equal(process.env.NODE_ENV, 'test');
  const url = new URL(process.env.DATABASE_URL || '');
  assert(['postgresql:', 'postgres:'].includes(url.protocol));
  assert.equal(url.hostname, '127.0.0.1');
  assert(/^\/see_(test|commerce_[a-z0-9_]+)$/.test(url.pathname));
  assert(!url.search && !url.hash, 'use a plain local test database URL');
  await prisma.users.create({
    data: {
      id: artistId, displayName: 'Synthetic artist', role: 'ARTIST',
      email: artistId + '@example.test', updatedAt: new Date(),
      artists: { create: { stripeAccountId: account, isStripeOnboarded: true } },
    },
  });
  for (const zone of ['America/Chicago', 'UTC', 'Asia/Kathmandu']) await zoneCases(zone);
  await competition();
}

process.exitCode = 1;
main()
  .then(async () => {
    await prisma.$disconnect();
    console.log('PASS SEE reservation verification complete');
    process.exitCode = 0;
  })
  .catch(async error => {
    console.error(error instanceof assert.AssertionError ? error.message : 'Reservation test failed');
    await prisma.$disconnect().catch(() => console.error('Test disconnect failed'));
  });
