jest.mock('@/lib/stripe', () => ({
  PLATFORM_FEE_RATE: 0.1,
  calculatePlatformFeeCents: (cents: number) => Math.round(cents * 0.1),
  createOrRetrieveCustomer: jest.fn(),
  createOneTimeCheckoutSession: jest.fn(),
}));
jest.mock('@/lib/fan-list', () => ({ joinFanList: jest.fn() }));
jest.mock('@/lib/marketing-events', () => ({ emitMarketingEvent: jest.fn() }));

import { prisma } from '@/lib/prisma';
import { createOneTimeCheckoutSession, createOrRetrieveCustomer } from '@/lib/stripe';
import {
  checkInTicket,
  createEvent,
  createEventSchema,
  getEventAvailability,
  listAttendees,
  toPublicEvent,
  updateEvent,
} from '@/lib/events';
import {
  createPurchaseCheckout,
  handlePurchaseChargeRefunded,
  handlePurchaseCheckoutExpired,
  handlePurchaseCheckoutPaid,
  PURCHASE_METADATA_KIND,
} from '@/lib/purchases';

const db = prisma as any;
const HOUR = 3_600_000;
const NOW = new Date('2026-12-11T12:00:00Z');

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ev_1',
    artistId: 'artist_1',
    title: 'Nahvee live',
    description: null,
    venueName: 'The Hall',
    address: '1 Main St',
    city: 'Chicago',
    startsAt: new Date(Date.now() + 48 * HOUR),
    endsAt: null,
    timezone: 'America/Chicago',
    ticketPrice: { toString: () => '25' },
    currency: 'usd',
    salesStartAt: null,
    presaleStartsAt: null,
    capacity: 100,
    soldCount: 0,
    reservedCount: 0,
    status: 'PUBLISHED',
    ...overrides,
  };
}

const ORIGINAL_UNPARK = process.env.NEXT_PUBLIC_UNPARK_FEATURES;
afterAll(() => {
  process.env.NEXT_PUBLIC_UNPARK_FEATURES = ORIGINAL_UNPARK;
});

describe('event availability', () => {
  const at = (h: number) => new Date(NOW.getTime() + h * HOUR);
  const base = {
    status: 'PUBLISHED',
    startsAt: at(48),
    salesStartAt: null,
    presaleStartsAt: null,
    capacity: 10,
    soldCount: 0,
    reservedCount: 0,
  };

  it('is on sale once published, until it starts', () => {
    expect(getEventAvailability(base, NOW)).toBe('on_sale');
    expect(getEventAvailability(base, at(48))).toBe('ended');
    expect(getEventAvailability({ ...base, status: 'DRAFT' }, NOW)).toBe('unavailable');
    expect(getEventAvailability({ ...base, status: 'CANCELED' }, NOW)).toBe('unavailable');
  });

  it('counts held tickets against capacity', () => {
    expect(getEventAvailability({ ...base, soldCount: 8, reservedCount: 2 }, NOW)).toBe('sold_out');
    expect(getEventAvailability({ ...base, capacity: null, soldCount: 999 }, NOW)).toBe('on_sale');
  });

  it('runs a members presale before general sales', () => {
    const e = { ...base, salesStartAt: at(24), presaleStartsAt: at(2) };
    expect(getEventAvailability(e, NOW)).toBe('not_started');
    expect(getEventAvailability(e, at(3))).toBe('presale');
    expect(getEventAvailability(e, at(25))).toBe('on_sale');
  });
});

describe('creating and editing events', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.events.create.mockImplementation(({ data }: any) => Promise.resolve(data));
    db.events.update.mockImplementation(({ data }: any) => Promise.resolve(data));
    // Edits run in a transaction; hand the callback the same mocked client.
    db.$transaction.mockImplementation((callback: (tx: unknown) => unknown) => callback(db));
  });

  const valid = {
    title: 'Nahvee live',
    venueName: 'The Hall',
    city: 'Chicago',
    startsAt: '2027-01-20T02:00:00Z',
    ticketPrice: 25,
    capacity: 200,
  };

  it('creates a draft owned by the artist', async () => {
    const created = await createEvent('artist_1', createEventSchema.parse(valid));
    expect(created).toMatchObject({ artistId: 'artist_1', status: 'DRAFT', capacity: 200 });
  });

  it('rejects bad input', () => {
    expect(() => createEventSchema.parse({ ...valid, ticketPrice: 0.1 })).toThrow();
    expect(() => createEventSchema.parse({ ...valid, ticketPrice: 1.005 })).toThrow(
      'Ticket price must be in whole cents'
    );
    expect(createEventSchema.parse({ ...valid, ticketPrice: 19.99 }).ticketPrice).toBe(19.99);
    expect(() => createEventSchema.parse({ ...valid, timezone: 'Mars/Base' })).toThrow();
    expect(() => createEventSchema.parse({ ...valid, status: 'PUBLISHED' })).toThrow();
  });

  it('rejects dates that do not make sense', async () => {
    await expect(
      createEvent('artist_1', createEventSchema.parse({ ...valid, endsAt: '2027-01-19T00:00:00Z' }))
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      createEvent(
        'artist_1',
        createEventSchema.parse({ ...valid, presaleStartsAt: '2027-01-01T00:00:00Z' })
      )
    ).rejects.toMatchObject({ message: 'A presale needs a date when general sales open' });
  });

  it("refuses to edit another artist's event", async () => {
    db.events.findUnique.mockResolvedValue(event({ artistId: 'artist_2' }));
    await expect(updateEvent('artist_1', 'ev_1', { title: 'x' })).rejects.toMatchObject({
      status: 404,
    });
  });

  it('locks the price and capacity floor once tickets are out', async () => {
    db.events.findUnique.mockResolvedValue(event({ soldCount: 5, reservedCount: 1 }));
    await expect(updateEvent('artist_1', 'ev_1', { ticketPrice: 30 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(updateEvent('artist_1', 'ev_1', { capacity: 5 })).rejects.toMatchObject({
      status: 400,
    });
    await expect(updateEvent('artist_1', 'ev_1', { status: 'DRAFT' })).rejects.toMatchObject({
      status: 400,
    });
    await expect(updateEvent('artist_1', 'ev_1', { capacity: 6 })).resolves.toBeTruthy();
    await expect(updateEvent('artist_1', 'ev_1', { ticketPrice: 25 })).resolves.toBeTruthy();
  });

  it('locks the event row before checking tickets out, then writes in the same transaction', async () => {
    db.events.findUnique.mockResolvedValue(event({ soldCount: 5, reservedCount: 1 }));
    await updateEvent('artist_1', 'ev_1', { capacity: 6 });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    const lockSql = (db.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(lockSql).toContain('FOR UPDATE');
    const lockOrder = db.$queryRaw.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(db.events.findUnique.mock.invocationCallOrder[0]);
    expect(db.events.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
      db.events.update.mock.invocationCallOrder[0]
    );
  });

  it('does not let a canceled event change', async () => {
    db.events.findUnique.mockResolvedValue(event({ status: 'CANCELED' }));
    await expect(updateEvent('artist_1', 'ev_1', { status: 'PUBLISHED' })).rejects.toMatchObject({
      status: 400,
    });
  });

  it('shows tickets left without internal counts', () => {
    const pub = toPublicEvent(event({ soldCount: 10, reservedCount: 5 }) as any);
    expect(pub.ticketsLeft).toBe(85);
    expect(pub).not.toHaveProperty('soldCount');
    expect(pub.ticketPrice).toBe(25);
  });
});

describe('event tickets through the purchase flow', () => {
  const fan = { id: 'fan_1', email: 'fan@example.com', displayName: 'Fan' };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_UNPARK_FEATURES = 'events';
    db.$executeRaw.mockResolvedValue(1);
    db.events.findUnique.mockResolvedValue(event());
    db.events.updateMany.mockResolvedValue({ count: 1 });
    db.artists.findUnique.mockResolvedValue({
      userId: 'artist_1',
      stripeAccountId: 'acct_artist',
      isStripeOnboarded: true,
    });
    db.purchases.findFirst.mockResolvedValue(null);
    db.purchases.create.mockResolvedValue({});
    db.purchases.update.mockResolvedValue({});
    db.subscriptions.findFirst.mockResolvedValue(null);
    (createOrRetrieveCustomer as jest.Mock).mockResolvedValue('cus_1');
    (createOneTimeCheckoutSession as jest.Mock).mockResolvedValue({
      id: 'cs_ev',
      url: 'https://checkout.test/cs_ev',
    });
  });

  it('cannot be bought while the feature is parked', async () => {
    process.env.NEXT_PUBLIC_UNPARK_FEATURES = '';
    await expect(
      createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: '' })
    ).rejects.toMatchObject({ status: 404 });
    expect(db.purchases.create).not.toHaveBeenCalled();
  });

  it('sells a ticket at the server price and holds a place', async () => {
    await createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: 'https://app.test' });

    const created = db.purchases.create.mock.calls[0][0].data;
    expect(created).toMatchObject({ itemType: 'EVENT_TICKET', itemId: 'ev_1', amount: 25, platformFee: 2.5 });
    const sql = (db.$executeRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('UPDATE "events"');
    expect(sql).toContain('"soldCount" + "reservedCount" < "capacity"');
    expect((createOneTimeCheckoutSession as jest.Mock).mock.calls[0][0].cancelUrl).toBe(
      'https://app.test/events/ev_1?canceled=true'
    );
  });

  it('refuses a fan-chosen amount and a sold-out event', async () => {
    await expect(
      createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', amountCents: 100, baseUrl: '' })
    ).rejects.toMatchObject({ status: 400 });
    db.$executeRaw.mockResolvedValue(0);
    await expect(
      createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: '' })
    ).rejects.toMatchObject({ status: 409, message: 'This event is sold out' });
  });

  it('holds a ticket only at the price the checkout charges', async () => {
    await createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: '' });
    const [strings, ...values] = db.$executeRaw.mock.calls[0];
    expect((strings as string[]).join('?')).toContain('ROUND("ticketPrice" * 100) =');
    expect(values).toContain(2500);

    // The artist changed the price between the read and the hold.
    db.$executeRaw.mockResolvedValue(0);
    db.events.findUnique
      .mockResolvedValueOnce(event())
      .mockResolvedValueOnce({ ticketPrice: 30 });
    await expect(
      createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: '' })
    ).rejects.toMatchObject({ status: 409, message: 'The ticket price just changed. Please try again' });
    expect(db.purchases.create).toHaveBeenCalledTimes(1);
  });

  it('keeps the presale for members', async () => {
    db.events.findUnique.mockResolvedValue(
      event({
        salesStartAt: new Date(Date.now() + 24 * HOUR),
        presaleStartsAt: new Date(Date.now() - HOUR),
      })
    );
    await expect(
      createPurchaseCheckout({ fan, itemType: 'EVENT_TICKET', itemId: 'ev_1', baseUrl: '' })
    ).rejects.toMatchObject({ status: 403 });
  });

  const evPurchase = {
    id: 'pur_ev',
    fanId: 'fan_1',
    artistId: 'artist_1',
    itemType: 'EVENT_TICKET',
    itemId: 'ev_1',
    title: 'Ticket: Nahvee live',
    amount: { toString: () => '25' },
    currency: 'usd',
    platformFee: { toString: () => '2.5' },
    status: 'PENDING',
    stripeAccountId: 'acct_artist',
    stripeCheckoutSessionId: 'cs_ev',
  };
  const session = {
    id: 'cs_ev',
    mode: 'payment',
    payment_status: 'paid',
    amount_total: 2500,
    payment_intent: 'pi_ev',
    metadata: { kind: PURCHASE_METADATA_KIND, purchaseId: 'pur_ev' },
  } as any;

  // A separate transaction client, so the tests can see which writes ran in it.
  function useTransaction() {
    const tx = {
      purchases: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      events: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), update: jest.fn() },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    db.$transaction.mockImplementation((callback: (client: unknown) => unknown) => callback(tx));
    return tx;
  }

  it('turns the hold into a sale when paid, in the same transaction as the status', async () => {
    const tx = useTransaction();
    db.purchases.findUnique.mockResolvedValue(evPurchase);
    db.artists.update.mockResolvedValue({});
    await handlePurchaseCheckoutPaid(session);
    expect(tx.purchases.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: evPurchase.id, status: 'PENDING' },
      data: { status: 'PAID' },
    });
    const sql = (tx.$executeRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('"soldCount" = "soldCount" + 1');
    expect(tx.$executeRaw.mock.calls[0][1]).toBe('ev_1');
    expect(db.purchases.updateMany).not.toHaveBeenCalled();
    expect(db.$executeRaw).not.toHaveBeenCalled();
  });

  it('fails the webhook (so Stripe retries) when the ticket counter cannot be updated', async () => {
    const tx = useTransaction();
    tx.$executeRaw.mockRejectedValue(new Error('db down'));
    db.purchases.findUnique.mockResolvedValue(evPurchase);
    await expect(handlePurchaseCheckoutPaid(session)).rejects.toThrow('db down');
    expect(db.artists.update).not.toHaveBeenCalled();
  });

  it('gives the place back when the checkout expires, and on a full refund, in the same transaction', async () => {
    let tx = useTransaction();
    db.purchases.findUnique.mockResolvedValue(evPurchase);
    await handlePurchaseCheckoutExpired(session);
    expect(tx.purchases.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: evPurchase.id, status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
    expect(tx.events.updateMany).toHaveBeenCalledWith({
      where: { id: 'ev_1', reservedCount: { gt: 0 } },
      data: { reservedCount: { decrement: 1 } },
    });

    tx = useTransaction();
    db.purchases.findUnique.mockResolvedValue({ ...evPurchase, status: 'PAID', stripePaymentIntentId: 'pi_ev' });
    db.artists.update.mockResolvedValue({});
    await handlePurchaseChargeRefunded({ refunded: true, payment_intent: 'pi_ev' } as any);
    expect(tx.purchases.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: evPurchase.id, status: 'PAID' },
      data: { status: 'REFUNDED' },
    });
    expect(tx.events.updateMany).toHaveBeenCalledWith({
      where: { id: 'ev_1', soldCount: { gt: 0 } },
      data: { soldCount: { decrement: 1 } },
    });
    expect(db.events.updateMany).not.toHaveBeenCalled();
  });

  it('does not touch the counter when the purchase was already handled', async () => {
    const tx = useTransaction();
    tx.purchases.updateMany.mockResolvedValue({ count: 0 });
    db.purchases.findUnique.mockResolvedValue(evPurchase);
    await handlePurchaseCheckoutExpired(session);
    await handlePurchaseCheckoutPaid(session);
    expect(tx.events.updateMany).not.toHaveBeenCalled();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('door check-in', () => {
  const ticket = {
    id: 'pur_ev',
    itemType: 'EVENT_TICKET',
    itemId: 'ev_1',
    artistId: 'artist_1',
    status: 'PAID',
    users: { displayName: 'Fan' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    db.events.findUnique.mockResolvedValue(event());
    db.purchases.findUnique.mockResolvedValue(ticket);
    db.event_checkins.findUnique.mockResolvedValue(null);
    db.event_checkins.create.mockImplementation(({ data }: any) =>
      Promise.resolve({ ...data, checkedInAt: NOW })
    );
  });

  it('checks a paid ticket in once', async () => {
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).resolves.toMatchObject({
      status: 'checked_in',
      fanName: 'Fan',
    });
    db.event_checkins.findUnique.mockResolvedValue({ checkedInAt: NOW });
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).resolves.toMatchObject({
      status: 'already_checked_in',
    });
  });

  it('treats a simultaneous second scan as already checked in', async () => {
    db.event_checkins.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    db.event_checkins.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ checkedInAt: NOW });
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).resolves.toMatchObject({
      status: 'already_checked_in',
    });
  });

  it('refuses tickets for other events, refunded tickets and other artists', async () => {
    db.purchases.findUnique.mockResolvedValue({ ...ticket, itemId: 'ev_2' });
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).rejects.toMatchObject({ status: 404 });

    db.purchases.findUnique.mockResolvedValue({ ...ticket, itemType: 'DROP' });
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).rejects.toMatchObject({ status: 404 });

    db.purchases.findUnique.mockResolvedValue({ ...ticket, status: 'REFUNDED' });
    await expect(checkInTicket('artist_1', 'ev_1', 'pur_ev')).rejects.toMatchObject({ status: 400 });

    db.purchases.findUnique.mockResolvedValue(ticket);
    await expect(checkInTicket('artist_2', 'ev_1', 'pur_ev')).rejects.toMatchObject({ status: 404 });
    expect(db.event_checkins.create).not.toHaveBeenCalled();
  });

  it('lists paid ticket holders with their check-in time', async () => {
    db.purchases.findMany.mockResolvedValue([
      { id: 'pur_a', paidAt: NOW, users: { displayName: 'A' } },
      { id: 'pur_b', paidAt: NOW, users: { displayName: 'B' } },
    ]);
    db.event_checkins.findMany.mockResolvedValue([{ purchaseId: 'pur_b', checkedInAt: NOW }]);
    const list = await listAttendees('artist_1', 'ev_1');
    expect(list).toEqual([
      { ticketId: 'pur_a', fanName: 'A', paidAt: NOW.toISOString(), checkedInAt: null },
      { ticketId: 'pur_b', fanName: 'B', paidAt: NOW.toISOString(), checkedInAt: NOW.toISOString() },
    ]);
    expect(db.purchases.findMany.mock.calls[0][0].where).toEqual({
      itemType: 'EVENT_TICKET',
      itemId: 'ev_1',
      status: 'PAID',
    });
  });
});
