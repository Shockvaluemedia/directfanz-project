jest.mock('@/lib/prisma', () => ({
  prisma: {
    drops: { findMany: jest.fn() },
    content: { findMany: jest.fn() },
    companies: { findMany: jest.fn() },
    purchases: { findMany: jest.fn() },
  },
}));

import { getArtistDrops } from '@/lib/artist-drops';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'd1',
  title: 'First single',
  description: null,
  status: 'PUBLISHED',
  priceType: 'FIXED',
  price: { toString: () => '4.50' },
  startsAt: new Date(Date.now() - 60_000),
  presaleStartsAt: null,
  endsAt: null,
  quantityLimit: 10,
  memberDiscountPercent: null,
  soldCount: 0,
  reservedCount: 0,
  seeReleaseId: null,
  sellerCompany: null,
  seeRelease: null,
  drop_content: [{ content: { id: 'c1', title: 'Song', type: 'AUDIO', status: 'PUBLISHED' } }],
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  db.content.findMany.mockResolvedValue([]);
  db.companies.findMany.mockResolvedValue([]);
  db.purchases.findMany.mockResolvedValue([]);
});

describe('getArtistDrops', () => {
  it('reads only this artist and offers only content that can be sold', async () => {
    db.drops.findMany.mockResolvedValue([row()]);

    const { drops } = await getArtistDrops('artist');

    expect(db.drops.findMany.mock.calls[0][0].where).toEqual({ artistId: 'artist' });
    expect(db.content.findMany.mock.calls[0][0].where).toEqual({
      artistId: 'artist',
      visibility: { not: 'PUBLIC' },
      status: { not: 'REJECTED' },
    });
    expect(drops[0]).toMatchObject({
      price: 4.5,
      availability: 'on_sale',
      locked: false,
      blocked: false,
      linkedRelease: false,
      items: [{ id: 'c1', title: 'Song', type: 'AUDIO' }],
    });
  });

  it('offers a roster company as seller without exposing its payment account', async () => {
    db.companies.findMany.mockResolvedValue([
      { id: 'co', name: 'Test Label', stripeAccountId: 'acct_co', isStripeOnboarded: true },
    ]);
    db.drops.findMany.mockResolvedValue([
      row({ seeReleaseId: 'rel_1', sellerCompany: { id: 'co', name: 'Test Label' } }),
    ]);

    const result = await getArtistDrops('artist');

    expect(result.companies).toEqual([{ id: 'co', name: 'Test Label' }]);
    expect(result.drops[0].soldBy).toEqual({ id: 'co', name: 'Test Label' });
    expect(db.companies.findMany.mock.calls[0][0].where).toEqual({
      internal: true,
      people: { some: { userId: 'artist', role: 'ARTIST', status: 'ACCEPTED' } },
    });
  });

  it('offers a release only private audio, and says when an order fixed its price', async () => {
    const audio = { type: 'AUDIO', visibility: 'PRIVATE', status: 'PUBLISHED' };
    db.content.findMany.mockResolvedValue([
      { ...audio, id: 'ok', title: 'Song' },
      { ...audio, id: 'members', title: 'For members', visibility: 'SUBSCRIBERS_ONLY' },
      { ...audio, id: 'video', title: 'Video', type: 'VIDEO' },
      { ...audio, id: 'waiting', title: 'Waiting', status: 'PENDING' },
    ]);
    db.purchases.findMany.mockResolvedValue([{ seeReleaseId: 'rel_1' }]);
    db.drops.findMany.mockResolvedValue([
      row({ seeReleaseId: 'rel_1', seeRelease: { recordingId: 'rec_1' } }),
      row({ id: 'd2', seeReleaseId: 'rel_2', seeRelease: { recordingId: 'rec_2' } }),
      row({ id: 'd3' }),
    ]);

    const { recordings, sellable, drops } = await getArtistDrops('artist');

    expect(recordings).toEqual([{ id: 'ok', title: 'Song', type: 'AUDIO' }]);
    expect(sellable).toHaveLength(4);
    expect(drops.map(drop => [drop.recordingId, drop.ordered])).toEqual([
      ['rec_1', true],
      ['rec_2', false],
      [null, false],
    ]);
  });

  it('locks a drop while a fan is paying for it', async () => {
    db.drops.findMany.mockResolvedValue([row({ reservedCount: 1 })]);

    expect((await getArtistDrops('artist')).drops[0].locked).toBe(true);
  });

  it('marks a drop that holds something an admin took down', async () => {
    db.drops.findMany.mockResolvedValue([
      row({
        drop_content: [{ content: { id: 'c1', title: 'Song', type: 'AUDIO', status: 'REJECTED' } }],
      }),
    ]);

    expect((await getArtistDrops('artist')).drops[0].blocked).toBe(true);
  });
});
