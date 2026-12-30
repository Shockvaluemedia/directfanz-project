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
  it('says who gets in and counts paid tickets', async () => {
    db.live_streams.findMany.mockResolvedValue([
      row('free'),
      row('members', { isPublic: false, tierIds: '["t1"]' }),
      row('ticket', { requiresPayment: true, paymentAmount: 5 }),
    ]);
    db.purchases.groupBy.mockResolvedValue([{ itemId: 'ticket', _count: { _all: 3 } }]);

    const parties = await getArtistParties('artist');

    expect(db.live_streams.findMany.mock.calls[0][0].where).toEqual({ artistId: 'artist' });
    expect(db.purchases.groupBy.mock.calls[0][0].where.status).toBe('PAID');
    expect(parties.map(party => [party.access, party.price, party.ticketsSold])).toEqual([
      ['EVERYONE', null, 0],
      ['MEMBERS', null, 0],
      ['TICKET', 5, 3],
    ]);
  });
});
