jest.mock('@/lib/prisma', () => ({
  prisma: {
    content: { findMany: jest.fn(), count: jest.fn() },
    subscriptions: { findMany: jest.fn() },
  },
}));

import { getArtistListing, getFeed } from '@/lib/content-listing';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  title: 'Song',
  type: 'AUDIO',
  thumbnailUrl: '/art.png',
  visibility: 'PUBLIC',
  createdAt: new Date('2027-01-01T00:00:00Z'),
  users: { displayName: 'Casey' },
  tiers: [],
  ...overrides,
});

describe('content listings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.content.findMany.mockResolvedValue([]);
    db.content.count.mockResolvedValue(0);
    db.subscriptions.findMany.mockResolvedValue([]);
  });

  it('marks members-only items and hides a locked photo', async () => {
    db.content.findMany.mockResolvedValue([
      row(),
      row({ id: 'c2', visibility: 'SUBSCRIBERS_ONLY', tiers: [{ id: 't1' }] }),
      row({ id: 'c3', type: 'IMAGE', visibility: 'SUBSCRIBERS_ONLY', tiers: [{ id: 't1' }] }),
    ]);

    const visitor = await getArtistListing('artist', null);
    expect(visitor.map(item => [item.locked, item.poster])).toEqual([
      [false, '/art.png'],
      [true, '/art.png'],
      [true, null],
    ]);
    expect(db.subscriptions.findMany).not.toHaveBeenCalled();

    db.subscriptions.findMany.mockResolvedValue([{ artistId: 'artist', tierId: 't1' }]);
    const member = await getArtistListing('artist', 'fan');
    expect(member.map(item => item.locked)).toEqual([false, false, false]);
    expect(member[2].poster).toBe('/art.png');
  });

  it('never selects the file address or lists removed and private uploads', async () => {
    await getArtistListing('artist', 'fan');

    const query = db.content.findMany.mock.calls[0][0];
    expect(query.select).not.toHaveProperty('fileUrl');
    expect(query.where).toMatchObject({
      artistId: 'artist',
      status: { not: 'REJECTED' },
      users: { status: 'ACTIVE' },
    });
    expect(query.where.OR).toEqual([
      { visibility: 'PUBLIC' },
      { visibility: { not: 'PRIVATE' }, tiers: { some: { isActive: true } } },
    ]);
  });

  it('gives a private storage reference an app address', async () => {
    db.content.findMany.mockResolvedValue([row({ thumbnailUrl: 's3://bucket/key.png' })]);
    expect((await getArtistListing('artist', null))[0].poster).toBe('/api/content/c1/thumbnail');
  });

  it('keeps the members feed to paid memberships', async () => {
    db.subscriptions.findMany.mockResolvedValue([{ artistId: 'a1', tierId: 't1' }]);

    const feed = await getFeed('fan', { tab: 'members', type: 'VIDEO', search: '', page: 2 });

    expect(db.subscriptions.findMany.mock.calls[0][0].where).toMatchObject({
      fanId: 'fan',
      status: 'ACTIVE',
      currentPeriodEnd: { gte: expect.any(Date) },
    });
    const query = db.content.findMany.mock.calls[0][0];
    expect(query.skip).toBe(12);
    expect(query.where.type).toBe('VIDEO');
    expect(query.where.AND[0]).toEqual({
      artistId: { in: ['a1'] },
      OR: [{ visibility: 'PUBLIC' }, { tiers: { some: { id: { in: ['t1'] }, isActive: true } } }],
    });
    expect(feed.memberships).toBe(1);
  });

  it('shows only public uploads to everyone else', async () => {
    await getFeed('fan', { tab: 'new', type: null, search: 'tour', page: 1 });
    expect(db.content.findMany.mock.calls[0][0].where.AND[0]).toEqual({ visibility: 'PUBLIC' });
  });
});
