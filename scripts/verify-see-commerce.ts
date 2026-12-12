// Run only against a disposable, migrated local PostgreSQL database named see_commerce_*.
// No remote calls. The synthetic rows are intentionally left for inspection.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { createSeeEvent, newSeeId, signSeeBody } from '@/lib/see/contracts';
import { POST } from '@/app/api/see/events/route';
import { prisma } from '@/lib/prisma';
import { updateDrop } from '@/lib/drops';
import { stripe } from '@/lib/stripe';
import {
  createPurchaseCheckout,
  handlePurchaseCheckoutPaid,
  handlePurchaseCheckoutExpired,
  handlePurchaseChargeRefunded,
  hasPaidPurchase,
  resolvePurchaseItem,
} from '@/lib/purchases';

async function scenario(outcome: 'review' | 'refund' | 'late' | 'market') {
  const url = new URL(process.env.DATABASE_URL || '');
  assert(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert(/^\/see_commerce_[a-z0-9_]+$/.test(url.pathname));
  assert.equal(process.env.NODE_ENV, 'test');
  const secret = randomBytes(32).toString('hex');
  Object.assign(process.env, {
    SEE_INTEGRATION_ENABLED: 'true',
    SEE_CHECKOUT_ENABLED: '1',
    SEE_EVENT_SIGNING_SECRETS: secret,
    SEE_RIGHTS_ACCESS_TOKEN: 'synthetic',
    SEE_API_ORIGIN: 'https://core.example.test',
  });

  const artistId = randomUUID();
  const fan = {
    id: randomUUID(),
    displayName: 'Test buyer',
    email: randomUUID() + '@example.test',
  };
  const tenantRef = 'ten_01ARZ3NDEKTSV4RRFFQ69G5FAV';
  const recordingId = newSeeId('recording');
  const releaseId = newSeeId('release');
  const externalArtist = newSeeId('artist');
  const contentId = randomUUID();
  const accountId = randomUUID();
  const sessionId = randomUUID();
  const now = new Date();
  await prisma.users.create({
    data: {
      id: artistId,
      role: 'ARTIST',
      displayName: 'Test artist',
      email: artistId + '@example.test',
      updatedAt: now,
      artists: { create: { stripeAccountId: accountId, isStripeOnboarded: true } },
    },
  });
  await prisma.users.create({ data: { ...fan, updatedAt: now } });
  await prisma.content.create({
    data: {
      id: contentId,
      artistId,
      title: 'Private audio',
      type: 'AUDIO',
      visibility: 'PRIVATE',
      fileSize: 100,
      fileUrl: 'private/fixture',
      format: 'mp3',
      tags: '[]',
      updatedAt: now,
    },
  });

  let status: 'cleared' | 'blocked' = 'cleared';
  const decision = () => ({
    see_asset_id: releaseId,
    territory: 'US',
    status,
    effective_date: '2025-01-01',
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(
      url,
      'https://core.example.test/rights/v1/clearances/' + releaseId + '?territory=US'
    );
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('x-tenant-id'), tenantRef);
    assert.equal(headers.get('authorization'), 'Bearer synthetic');
    assert.equal(init?.cache, 'no-store');
    return Response.json(decision());
  };
  Object.assign(stripe.customers, { list: async () => ({ data: [{ id: 'cus_test' }] }) });
  Object.assign(stripe.checkout.sessions, {
    create: async (params: Stripe.Checkout.SessionCreateParams) => {
      assert.equal(params.billing_address_collection, 'required');
      return { id: sessionId, url: 'https://checkout.example.test' };
    },
  });

  async function send(event: ReturnType<typeof createSeeEvent>) {
    if ('reasons' in event) throw Error(event.reasons.join(', '));
    const body = JSON.stringify(event.value);
    const request = new Request('http://localhost/api/see/events', {
      method: 'POST',
      headers: { 'see-signature': await signSeeBody(secret, body) },
      body,
    });
    return (await POST(request)).status;
  }
  const published = createSeeEvent('release.published@1', 'sonic-launchpad', {
    see_artist_id: externalArtist,
    see_recording_ids: [recordingId],
    see_release_id: releaseId,
    release_type: 'single',
    release_date: '2025-01-01',
    title: 'Pilot',
  });
  assert.equal(await send(published), 409);
  await prisma.see_artists.create({
    data: { artistId: externalArtist, localArtistId: artistId, tenantRef },
  });
  assert.deepEqual((await Promise.all([send(published), send(published)])).sort(), [200, 202]);
  const drop = await prisma.drops.findUniqueOrThrow({ where: { seeReleaseId: releaseId } });
  assert.equal(drop.status, 'DRAFT');
  const activation = {
    status: 'PUBLISHED' as const,
    price: 10,
    contentIds: [contentId],
    seeRecordingId: recordingId,
  };
  await assert.rejects(
    updateDrop(artistId, drop.id, { ...activation, seeRecordingId: newSeeId('recording') })
  );
  status = 'blocked';
  await assert.rejects(updateDrop(artistId, drop.id, activation));
  status = 'cleared';
  assert.equal((await updateDrop(artistId, drop.id, activation)).status, 'PUBLISHED');
  await assert.rejects(resolvePurchaseItem('DROP', drop.id, { fanId: fan.id }));
  await prisma.see_markets.create({
    data: { fanId: fan.id, country: 'US', validUntil: new Date(Date.now() + 3600000) },
  });
  const { purchaseId } = await createPurchaseCheckout({
    fan,
    itemId: drop.id,
    itemType: 'DROP',
    baseUrl: 'https://app.example.test',
  });
  assert.equal(
    (await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } })).seeReleaseId,
    releaseId
  );

  const intent = randomUUID();
  const payment = {
    id: sessionId,
    payment_status: 'paid',
    payment_intent: intent,
    amount_total: 1000,
    currency: 'usd',
    metadata: { purchaseId },
    customer_details: { address: { country: 'US' } },
  } as Stripe.Checkout.Session;
  if (outcome === 'refund') {
    const session = payment;
    const pay = () => handlePurchaseCheckoutPaid(session, accountId);
    const refund = (n: number) =>
      handlePurchaseChargeRefunded(
        { payment_intent: intent, amount_refunded: n, refunded: n === 1000 } as Stripe.Charge,
        accountId
      );
    async function check(hasAccess: boolean, observations: number[]) {
      assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), hasAccess);
      const counters = await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } });
      assert.equal(counters.soldCount, Number(hasAccess));
      assert.equal(counters.reservedCount, 0);
      const ledger = await prisma.see_sales_ledger.findMany({
        where: { purchaseId },
        orderBy: { refundedMinor: 'asc' },
      });
      assert.deepEqual(
        ledger.map(r => r.refundedMinor),
        observations
      );
      assert.ok(
        ledger.every(
          r =>
            r.paymentIntentId === intent &&
            r.recordingId === recordingId &&
            r.tenantRef === tenantRef
        )
      );
      const artist = await prisma.artists.findUniqueOrThrow({ where: { userId: artistId } });
      assert.equal(
        Number(artist.totalEarnings),
        hasAccess ? (1000 - ledger[0].platformFeeMinor) / 100 : 0
      );
    }
    await Promise.all([pay(), pay()]);
    await check(true, [0]);
    await Promise.all([refund(100), refund(100)]);
    await refund(50);
    await check(true, [0, 100]);
    await Promise.all([refund(1000), refund(1000)]);
    await pay();
    await check(false, [0, 100, 1000]);
    process.stdout.write('PASS combined payment and refund scenario\n');
    return;
  }

  if (outcome === 'late' || outcome === 'market') {
    if (outcome === 'late') await handlePurchaseCheckoutExpired(payment, accountId);
    if (outcome === 'market') payment.customer_details!.address!.country = 'CA';
    await handlePurchaseCheckoutPaid(payment, accountId);
    const order = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
    assert.equal(order.status, 'REVIEW');
    assert.equal(order.reviewReason, outcome === 'late' ? 'LATE_PAYMENT' : 'MARKET_UNVERIFIED');
    assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), false);
    assert.equal(
      (await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } })).reservedCount,
      0
    );
    process.stdout.write('PASS payment review for ' + outcome + '\n');
    return;
  }

  // A late blocked signal cannot overrule current approval.
  assert.equal(
    await send(
      createSeeEvent('clearance.changed@1', 'sonic-rights', { ...decision(), status: 'blocked' })
    ),
    202
  );
  assert.equal(
    (await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } })).status,
    'PUBLISHED'
  );
  status = 'blocked';
  await assert.rejects(resolvePurchaseItem('DROP', drop.id, { fanId: fan.id }));
  assert.equal(await send(createSeeEvent('clearance.changed@1', 'sonic-rights', decision())), 202);
  const flagged = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
  assert.equal(flagged.reviewReason, 'RELEASE_UNAVAILABLE');
  assert.equal(flagged.status, 'PENDING');
  const session = payment;
  await handlePurchaseCheckoutPaid(session, accountId);
  await handlePurchaseCheckoutPaid(session, accountId);
  const held = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
  assert.equal(held.status, 'REVIEW');
  assert.equal(held.reviewReason, 'RELEASE_UNAVAILABLE');
  assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), false);
  const final = await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } });
  assert.equal(final.status, 'ARCHIVED');
  assert.equal(final.reservedCount, 0);
  assert.equal(final.soldCount, 0);
  await assert.rejects(updateDrop(artistId, drop.id, activation), /locked/);
  await assert.rejects(
    prisma.content.delete({ select: { id: true }, where: { id: contentId } }),
    /Media is locked|Foreign key/
  );
  process.stdout.write(
    'PASS durable replays, ownership, activation, market, checkout, suspension and payment review.\n'
  );
}
scenario('review')
  .then(() => scenario('late'))
  .then(() => scenario('market'))
  .then(() => scenario('refund'))
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
