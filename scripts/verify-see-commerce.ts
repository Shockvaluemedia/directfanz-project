// Run only against a disposable, migrated local PostgreSQL database named see_commerce_*.
// No remote calls. The synthetic rows are intentionally left for inspection.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import type Stripe from 'stripe';
import { changeSeeAccess } from '@/lib/see/access';
import { createSeeEvent, newSeeId, signSeeBody } from '@/lib/see/contracts';
import { recordSettlement, summarizeSettlements } from '@/lib/see/settlements';
import { POST } from '@/app/api/see/events/route';
import { prisma } from '@/lib/prisma';
import { updateDrop } from '@/lib/drops';
import { getCompany } from '@/lib/companies';
import { stripe } from '@/lib/stripe';
import { completeHeldPayment, refundHeldPayment } from '@/lib/payment-review';
import {
  createPurchaseCheckout,
  handlePurchaseCheckoutPaid,
  handlePurchaseCheckoutExpired,
  handlePurchaseChargeRefunded,
  hasPaidPurchase,
  resolvePurchaseItem,
} from '@/lib/purchases';

type Outcome =
  | 'review'
  | 'refund'
  | 'late'
  | 'market'
  | 'refund-first'
  | 'partial-first'
  | 'concurrent'
  | 'late-refund-first';

/** Streetlight's own company, opened by the migration. */
const COMPANY = 'streetlight';

async function scenario(outcome: Outcome, seller: 'artist' | 'company' = 'artist') {
  const byCompany = seller === 'company';
  const label = outcome + (byCompany ? ' (sold by the company)' : '');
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
      // An artist whose company sells for them needs no Stripe account of their own.
      artists: {
        create: byCompany ? {} : { stripeAccountId: accountId, isStripeOnboarded: true },
      },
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
  assert.equal(await send(published), 503);
  const artistUser = await prisma.users.findUniqueOrThrow({ where: { id: artistId } });
  const link = {
    action: 'link' as const,
    email: artistUser.email,
    artistId: externalArtist,
    tenantRef,
  };
  const links = await Promise.allSettled([
    changeSeeAccess(link, 'admin'),
    changeSeeAccess({ ...link, artistId: newSeeId('artist') }, 'admin'),
  ]);
  assert.equal(links.filter(result => result.status === 'fulfilled').length, 1);
  if (links[0].status === 'rejected') {
    const { artistId: other } = await prisma.see_artists.findFirstOrThrow({
      where: { localArtistId: artistId },
    });
    await changeSeeAccess({ action: 'unlink', artistId: other }, 'admin');
    await changeSeeAccess(link, 'admin');
  }
  await changeSeeAccess({ action: 'pause', artistId: externalArtist }, 'admin');
  assert.equal(await send(published), 503);
  await changeSeeAccess({ action: 'resume', artistId: externalArtist }, 'admin');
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
  const place = {
    id: randomUUID(),
    companyId: COMPANY,
    email: artistUser.email,
    userId: artistId,
    role: 'ARTIST',
    expiresAt: now,
  };
  const viewer = { ...place, id: randomUUID(), userId: fan.id, email: fan.email, role: 'VIEWER' };
  const setPlace = (id: string, status: string) =>
    prisma.company_people.update({ where: { id }, data: { status } });
  if (byCompany) {
    const sell = () => updateDrop(artistId, drop.id, { sellerCompanyId: COMPANY });
    await assert.rejects(sell(), /roster/);
    await prisma.company_people.createMany({ data: [place, { ...viewer, status: 'ACCEPTED' }] });
    await assert.rejects(sell(), /roster/, 'An open invite is not a place on the roster');
    await setPlace(place.id, 'ACCEPTED');
    assert.equal((await sell()).sellerCompanyId, COMPANY);
  }
  assert.equal((await updateDrop(artistId, drop.id, activation)).status, 'PUBLISHED');
  await assert.rejects(resolvePurchaseItem('DROP', drop.id, { fanId: fan.id }));
  await assert.rejects(
    changeSeeAccess({ action: 'unlink', artistId: externalArtist }, 'admin'),
    /only be paused/
  );
  await changeSeeAccess(
    {
      action: 'confirm-country',
      email: fan.email,
      validUntil: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
      checked: true,
    },
    'admin'
  );
  const buy = () =>
    createPurchaseCheckout({
      fan,
      itemId: drop.id,
      itemType: 'DROP',
      baseUrl: 'https://app.example.test',
    });
  if (byCompany) {
    await assert.rejects(updateDrop(artistId, drop.id, { sellerCompanyId: null }), /off sale/);
    await prisma.companies.update({
      where: { id: COMPANY },
      data: { stripeAccountId: accountId, isStripeOnboarded: false },
    });
    await assert.rejects(buy(), /not set up to receive payments/);
    await prisma.companies.update({ where: { id: COMPANY }, data: { isStripeOnboarded: true } });
    await setPlace(place.id, 'ENDED');
    await assert.rejects(buy(), /unavailable/, 'The company cannot sell for someone who left');
    await setPlace(place.id, 'ACCEPTED');
  }
  const salesBefore = byCompany ? (await getCompany(fan.id, COMPANY)).ownSales! : null;
  /** What this order added to the company's own totals. */
  async function companyAdded() {
    const after = (await getCompany(fan.id, COMPANY)).ownSales!;
    return [
      after.itemsSold - salesBefore!.itemsSold,
      after.grossCents - salesBefore!.grossCents,
      after.refundsCents - salesBefore!.refundsCents,
      after.platformFeeCents - salesBefore!.platformFeeCents,
    ];
  }
  const { purchaseId } = await buy();
  const order = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
  assert.deepEqual(
    [order.stripeAccountId, order.sellerCompanyId, Number(order.platformFee)],
    [accountId, byCompany ? COMPANY : null, 1]
  );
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
  // Reconcile the actual observations with a synthetic report where all fees reverse.
  async function checkFullyReversed() {
    const where = { purchaseId };
    const before = await prisma.see_sales_ledger.findMany({
      where,
      orderBy: { refundedMinor: 'asc' },
    });
    const first = before[0];
    assert.equal(first.refundedMinor, 0);
    assert.equal(before.at(-1)?.refundedMinor, 1000);
    const evidence = {
      purchaseId,
      paymentIntentId: intent,
      evidenceId: randomUUID(),
      currency: 'USD' as const,
      amountMinor: 1000,
      refundedMinor: 1000,
      retainedTaxMinor: 0,
      processorFeeMinor: 0,
      platformFeeMinor: first.platformFeeMinor,
      platformReversedMinor: first.platformFeeMinor,
    };
    assert.equal(await recordSettlement(prisma, evidence), 'applied');
    assert.equal(await recordSettlement(prisma, evidence), 'duplicate');
    const rows = await prisma.see_sales_ledger.findMany({ where });
    const nextMonth = new Date(first.month + '-01T00:00:00Z');
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const { payload } = summarizeSettlements({ tenantRef, recordingId, month: first.month }, rows, nextMonth);
    assert.deepEqual(
      [payload.units, payload.gross_minor, payload.fees_minor, payload.net_minor],
      [0, 0, 0, 0]
    );
  }

  if (outcome === 'refund-first' || outcome === 'concurrent' || outcome === 'late-refund-first') {
    const refund = {
      payment_intent: intent,
      amount_refunded: 1000,
      refunded: true,
      metadata: { purchaseId },
    } as Stripe.Charge;
    const reverse = () => handlePurchaseChargeRefunded(refund, accountId);
    const pay = () => handlePurchaseCheckoutPaid(payment, accountId);
    if (outcome === 'late-refund-first') await handlePurchaseCheckoutExpired(payment, accountId);
    if (outcome === 'concurrent') {
      await Promise.all([pay(), reverse(), pay(), reverse()]);
    } else {
      await reverse();
      await pay();
    }
    const order = await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } });
    const counters = await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } });
    const artist = await prisma.artists.findUniqueOrThrow({ where: { userId: artistId } });
    assert.deepEqual(
      {
        paid: order.status === 'PAID',
        access: await hasPaidPurchase(fan.id, 'DROP', drop.id),
        sold: counters.soldCount,
        reserved: counters.reservedCount,
        artistCredit: Number(artist.totalEarnings),
      },
      { paid: false, access: false, sold: 0, reserved: 0, artistCredit: 0 },
      'A full refund received before checkout completion must prevent paid access and credit'
    );
    assert.equal(order.status, 'REFUNDED');
    const rows = await prisma.see_sales_ledger.findMany({
      where: { purchaseId },
      orderBy: { refundedMinor: 'asc' },
    });
    if (outcome === 'late-refund-first') {
      assert.equal(order.reviewReason, 'LATE_PAYMENT');
      assert.equal(rows.length, 0);
    } else {
      assert.deepEqual(rows.map(r => r.refundedMinor), [0, 1000]);
      await checkFullyReversed();
    }
    process.stdout.write('PASS fully refunded purchase and inventory for ' + label + '\n');
    return;
  }

  if (outcome === 'refund' || outcome === 'partial-first') {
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
        hasAccess && !byCompany ? (1000 - ledger[0].platformFeeMinor) / 100 : 0,
        'A company sale never becomes the artist’s earnings'
      );
      if (byCompany) {
        const refunded = observations.at(-1)!;
        assert.deepEqual(await companyAdded(), [
          Number(hasAccess),
          1000,
          refunded,
          100 - refunded / 10,
        ]);
      }
    }
    if (outcome === 'partial-first') {
      const wrong = { payment_intent: intent, amount_refunded: 1000, refunded: true } as Stripe.Charge;
      await handlePurchaseChargeRefunded(wrong, randomUUID());
      await handlePurchaseChargeRefunded(wrong);
      await handlePurchaseCheckoutPaid(session);
      assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), false);
      await Promise.all([refund(100), refund(100), refund(50)]);
      await refund(25);
      await Promise.all([pay(), pay()]);
      await check(true, [0, 100]);
      await Promise.all([refund(1000), refund(100), pay()]);
      await check(false, [0, 100, 1000]);
      await checkFullyReversed();
      process.stdout.write('PASS early partial, stale refunds and account scope for ' + label + '\n');
      return;
    }
    await Promise.all([pay(), pay()]);
    await check(true, [0]);
    await Promise.all([refund(100), refund(100)]);
    await refund(50);
    await check(true, [0, 100]);
    await Promise.all([refund(1000), refund(1000)]);
    await pay();
    await check(false, [0, 100, 1000]);
    await checkFullyReversed();
    process.stdout.write('PASS combined payment and refund for ' + label + '\n');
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
    process.stdout.write('PASS payment review for ' + label + '\n');

    // An admin settles it. Stripe is simulated; the database work is real.
    const country = outcome === 'late' ? 'US' : 'CA';
    let feeReturned = 0;
    Object.assign(stripe.paymentIntents, {
      retrieve: async () => ({
        status: 'succeeded',
        amount_received: 1000,
        currency: 'usd',
        latest_charge: {
          paid: true,
          refunded: false,
          amount_refunded: 0,
          disputed: false,
          billing_details: { address: { country } },
        },
      }),
    });
    Object.assign(stripe.refunds, { create: async () => ({ id: 're_test' }) });
    Object.assign(stripe.applicationFees, {
      retrieve: async () => ({ amount: 100, amount_refunded: feeReturned }),
      createRefund: async (_id: string, params: { amount: number }) => {
        feeReturned += params.amount;
      },
    });
    const credit = async () =>
      Number((await prisma.artists.findUniqueOrThrow({ where: { userId: artistId } })).totalEarnings);
    if (outcome === 'late') {
      status = 'blocked';
      await assert.rejects(completeHeldPayment(purchaseId, 'admin'), /paused/);
      status = 'cleared';
      // A refund that arrives mid-completion waits, then takes the finished sale back.
      const answer = stripe.paymentIntents.retrieve;
      let race: Promise<void> | undefined;
      Object.assign(stripe.paymentIntents, {
        retrieve: async (...args: Parameters<typeof answer>) => {
          race ??= handlePurchaseChargeRefunded(
            {
              payment_intent: intent,
              amount: 1000,
              amount_refunded: 100,
              refunded: false,
            } as Stripe.Charge,
            accountId
          );
          await new Promise(resolve => setTimeout(resolve, 300));
          return answer(...args);
        },
      });
      const both = await Promise.allSettled([
        completeHeldPayment(purchaseId, 'admin'),
        completeHeldPayment(purchaseId, 'admin'),
      ]);
      assert.equal(both.filter(result => result.status === 'fulfilled').length, 1);
      assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), true);
      const counters = await prisma.drops.findUniqueOrThrow({ where: { id: drop.id } });
      assert.deepEqual([counters.soldCount, counters.reservedCount], [1, 0]);
      await race;
      const ledger = await prisma.see_sales_ledger.findMany({
        where: { purchaseId },
        orderBy: { refundedMinor: 'asc' },
      });
      assert.deepEqual(ledger.map(row => row.refundedMinor), [0, 100]);
      assert.equal(await credit(), byCompany ? 0 : 9);
    } else {
      await assert.rejects(completeHeldPayment(purchaseId, 'admin'), /country/);
      await refundHeldPayment(purchaseId, 'admin');
    }
    const refund = (amount_refunded: number) =>
      handlePurchaseChargeRefunded(
        {
          payment_intent: intent,
          application_fee: 'fee_test',
          amount: 1000,
          amount_refunded,
          refunded: amount_refunded === 1000,
        } as Stripe.Charge,
        accountId
      );
    await Promise.all([refund(250), refund(250)]);
    assert.equal(feeReturned, 25);
    await Promise.all([refund(1000), refund(250), refund(1000)]);
    assert.equal(feeReturned, 100);
    assert.equal(await credit(), 0);
    assert.equal(await hasPaidPurchase(fan.id, 'DROP', drop.id), false);
    assert.equal(
      (await prisma.purchases.findUniqueOrThrow({ where: { id: purchaseId } })).status,
      'REFUNDED'
    );
    process.stdout.write('PASS review settled and platform fee returned for ' + label + '\n');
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
  .then(() => scenario('refund-first'))
  .then(() => scenario('partial-first'))
  .then(() => scenario('concurrent'))
  .then(() => scenario('late-refund-first'))
  .then(() => scenario('refund', 'company'))
  .then(() => scenario('partial-first', 'company'))
  .then(() => scenario('refund-first', 'company'))
  .then(() => scenario('late', 'company'))
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
