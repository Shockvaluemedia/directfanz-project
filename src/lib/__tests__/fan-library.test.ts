jest.mock('@/lib/prisma', () => ({
  prisma: {
    purchases: { findMany: jest.fn(), findFirst: jest.fn() },
    subscriptions: { findMany: jest.fn() },
    drops: { findMany: jest.fn() },
    live_streams: { findMany: jest.fn() },
    events: { findMany: jest.fn() },
    users: { findMany: jest.fn() },
  },
}));
jest.mock('@/lib/events', () => ({ eventsEnabled: jest.fn(() => true) }));
jest.mock('@/lib/purchases', () => ({
  PURCHASE_STATUS: { PENDING: 'PENDING', PAID: 'PAID', REVIEW: 'REVIEW', FAILED: 'FAILED' },
}));

import { getCheckoutResult, getFanLibrary } from '@/lib/fan-library';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const NOW = new Date('2027-01-05T12:00:00Z');
const bought = new Date('2027-01-01T00:00:00Z');

const purchase = (id: string, itemType: string, itemId: string) => ({
  id,
  itemType,
  itemId,
  artistId: 'artist',
  createdAt: bought,
  sellerCompany: null as { name: string } | null,
});

beforeEach(() => {
  jest.clearAllMocks();
  for (const model of ['purchases', 'subscriptions', 'drops', 'live_streams', 'events'])
    db[model].findMany.mockResolvedValue([]);
  db.users.findMany.mockResolvedValue([{ id: 'artist', displayName: 'Nova', avatar: null }]);
});

describe('getFanLibrary', () => {
  it('lists a bought drop with the items that open it', async () => {
    db.purchases.findMany.mockResolvedValue([purchase('p1', 'DROP', 'd1')]);
    db.drops.findMany.mockResolvedValue([
      {
        id: 'd1',
        title: 'First Light',
        drop_content: [
          { content: { id: 'c1', title: 'Song', type: 'AUDIO', thumbnailUrl: '/art.png' } },
        ],
      },
    ]);

    const library = await getFanLibrary('fan', NOW);

    expect(library.drops).toEqual([
      {
        purchaseId: 'p1',
        dropId: 'd1',
        title: 'First Light',
        artistName: 'Nova',
        soldBy: 'Nova',
        artwork: '/art.png',
        boughtAt: bought.toISOString(),
        items: [{ id: 'c1', title: 'Song', type: 'AUDIO' }],
      },
    ]);
  });

  it('names the company that sold an order, not who sells the drop now', async () => {
    db.purchases.findMany.mockResolvedValue([
      { ...purchase('p1', 'DROP', 'd1'), sellerCompany: { name: 'Example Label' } },
      purchase('p2', 'DROP', 'd2'),
    ]);
    db.drops.findMany.mockResolvedValue([
      { id: 'd1', title: 'First Light', drop_content: [] },
      { id: 'd2', title: 'Second Light', drop_content: [] },
    ]);

    const { drops } = await getFanLibrary('fan', NOW);

    expect(drops.map(drop => [drop.artistName, drop.soldBy])).toEqual([
      ['Nova', 'Example Label'],
      ['Nova', 'Nova'],
    ]);
    expect(db.purchases.findMany.mock.calls[0][0].select.sellerCompany).toEqual({
      select: { name: true },
    });
  });

  it('only reads paid purchases and memberships that are still running', async () => {
    await getFanLibrary('fan', NOW);
    expect(db.purchases.findMany.mock.calls[0][0].where).toEqual({ fanId: 'fan', status: 'PAID' });
    expect(db.subscriptions.findMany.mock.calls[0][0].where).toEqual({
      fanId: 'fan',
      status: 'ACTIVE',
      currentPeriodEnd: { gte: NOW },
    });
  });

  it('puts a live party first, then tickets by date, and leaves out ones that are over', async () => {
    db.purchases.findMany.mockResolvedValue([
      purchase('p1', 'EVENT_TICKET', 'e1'),
      purchase('p2', 'LIVE_STREAM_TICKET', 's1'),
      purchase('p3', 'LIVE_STREAM_TICKET', 's2'),
      purchase('p4', 'LIVE_STREAM_TICKET', 'over'),
    ]);
    db.events.findMany.mockResolvedValue([
      {
        id: 'e1',
        title: 'Club Night',
        startsAt: new Date('2027-01-07T02:00:00Z'),
        venueName: 'The Room',
        city: 'Chicago',
        timezone: 'America/Chicago',
      },
    ]);
    db.live_streams.findMany.mockResolvedValue([
      {
        id: 's1',
        title: 'Later',
        status: 'SCHEDULED',
        scheduledAt: new Date('2027-01-09T00:00:00Z'),
        requiresPayment: true,
        paymentAmount: 5,
      },
      {
        id: 's2',
        title: 'Now',
        status: 'LIVE',
        scheduledAt: new Date('2027-01-05T11:00:00Z'),
        // Sold tickets, then made free.
        requiresPayment: false,
        paymentAmount: 5,
      },
    ]);

    const { tickets } = await getFanLibrary('fan', NOW);

    expect(tickets.map(ticket => ticket.title)).toEqual(['Now', 'Club Night', 'Later']);
    expect(tickets[1]).toMatchObject({
      place: 'The Room, Chicago',
      timeZone: 'America/Chicago',
      soldBy: 'Nova',
    });
    expect(tickets.map(ticket => ticket.href)).toEqual(['/stream/s2', '/events/e1', '/parties/s1']);
  });
});

describe('getCheckoutResult', () => {
  it.each([
    ['PAID', true, /is yours/],
    ['PENDING', false, /confirming your payment/],
    ['REVIEW', false, /being checked/],
    ['FAILED', false, /did not go through/],
  ])('explains a %s purchase', async (status, ready, text) => {
    db.purchases.findFirst.mockResolvedValue({ title: 'First Light', status });
    const result = await getCheckoutResult('fan', 'cs_1');
    expect(result).toEqual({ ready, text: expect.stringMatching(text) });
    expect(db.purchases.findFirst.mock.calls[0][0].where).toEqual({
      fanId: 'fan',
      stripeCheckoutSessionId: 'cs_1',
    });
  });

  it("says nothing about someone else's checkout", async () => {
    db.purchases.findFirst.mockResolvedValue(null);
    expect(await getCheckoutResult('fan', 'cs_other')).toBeNull();
  });
});
