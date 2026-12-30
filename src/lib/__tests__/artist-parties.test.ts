jest.mock('@/lib/prisma', () => ({
  prisma: { live_streams: { findMany: jest.fn() }, purchases: { groupBy: jest.fn() } },
}));

import { getArtistParties } from '@/lib/artist-parties';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const row = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  title: id,
  description: null,
  status: 'SCHEDULED',
  scheduledAt: null,
  isPublic: true,
  requiresPayment: false,
  paymentAmount: null,
  tierIds: '[]',
  _count: { stream_viewers: 0 },
  ...overrides,
});

describe('getArtistParties', () => {
  it('knows a ticket being paid for or under review keeps a party from being deleted', async () => {
    db.live_streams.findMany.mockResolvedValue([row('pending'), row('review'), row('none')]);
    db.purchases.groupBy.mockResolvedValue([
      { itemId: 'pending', status: 'PENDING', _count: { _all: 1 } },
      { itemId: 'review', status: 'REVIEW', _count: { _all: 1 } },
    ]);

    const parties = await getArtistParties('artist');

    expect(parties.map(party => [party.ticketsSold, party.hasHeldTickets])).toEqual([
      [0, true],
      [0, true],
      [0, false],
    ]);
  });

  it('says who gets in and counts paid tickets', async () => {
    db.live_streams.findMany.mockResolvedValue([
      row('free'),
      row('members', { isPublic: false, tierIds: '["t1"]' }),
      row('ticket', { requiresPayment: true, paymentAmount: 5 }),
    ]);
    db.purchases.groupBy.mockResolvedValue([
      { itemId: 'ticket', status: 'PAID', _count: { _all: 3 } },
      { itemId: 'ticket', status: 'PENDING', _count: { _all: 2 } },
    ]);

    const parties = await getArtistParties('artist');

    expect(db.live_streams.findMany.mock.lastCall[0].where).toEqual({ artistId: 'artist' });
    expect(parties.map(party => [party.access, party.price, party.ticketsSold])).toEqual([
      ['EVERYONE', null, 0],
      ['MEMBERS', null, 0],
      ['TICKET', 5, 3],
    ]);
  });
});
