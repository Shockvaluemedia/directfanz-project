jest.mock('@/lib/prisma', () => ({
  prisma: {
    messages: { count: jest.fn() },
    tiers: { count: jest.fn() },
    drops: { count: jest.fn() },
    artists: { findUnique: jest.fn() },
    subscriptions: { findMany: jest.fn() },
    purchases: { findMany: jest.fn() },
    comments: { findMany: jest.fn() },
    users: { findMany: jest.fn() },
  },
}));
jest.mock('@/lib/audience-analytics', () => ({ getAudienceAnalytics: jest.fn() }));

import { getArtistOverview } from '@/lib/artist-overview';
import { getAudienceAnalytics } from '@/lib/audience-analytics';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const NOW = new Date('2027-01-31T12:00:00Z');

const audience = (totalContent: number) => ({
  subscribers: { current: 3, newInPeriod: 2 },
  revenue: { current: 29, previous: 10 },
  content: { totalContent, totalViews: 7 },
});

beforeEach(() => {
  jest.clearAllMocks();
  (getAudienceAnalytics as jest.Mock).mockResolvedValue(audience(5));
  db.messages.count.mockResolvedValue(1);
  db.tiers.count.mockResolvedValue(1);
  db.drops.count.mockResolvedValue(1);
  db.artists.findUnique.mockResolvedValue({ isStripeOnboarded: true });
  for (const model of ['subscriptions', 'purchases', 'comments', 'users'])
    db[model].findMany.mockResolvedValue([]);
});

describe('getArtistOverview', () => {
  it('uses the same figures as the analytics page', async () => {
    const overview = await getArtistOverview('artist', NOW);

    expect(getAudienceAnalytics).toHaveBeenCalledWith('artist', '30d', NOW);
    expect(overview).toMatchObject({
      members: 3,
      newMembers: 2,
      sales: 29,
      previousSales: 10,
      contentCount: 5,
      views: 7,
      unreadMessages: 1,
      activity: [],
      todo: [],
    });
  });

  it('lists what fans did, newest first', async () => {
    db.subscriptions.findMany.mockResolvedValue([
      {
        id: 's1',
        createdAt: new Date('2027-01-10T00:00:00Z'),
        users: { displayName: 'Ada' },
        tiers: { name: 'Backstage' },
      },
    ]);
    db.purchases.findMany.mockResolvedValue([
      { id: 'p1', fanId: 'f1', itemType: 'DROP', paidAt: new Date('2027-01-20T00:00:00Z') },
    ]);
    db.users.findMany.mockResolvedValue([{ id: 'f1', displayName: 'Ben' }]);

    const { activity } = await getArtistOverview('artist', NOW);

    expect(activity.map(item => item.text)).toEqual(['Ben bought a drop', 'Ada joined Backstage']);
  });

  it('tells a new artist what to set up, in order', async () => {
    (getAudienceAnalytics as jest.Mock).mockResolvedValue(audience(0));
    db.tiers.count.mockResolvedValue(0);
    db.drops.count.mockResolvedValue(0);

    expect((await getArtistOverview('artist', NOW)).todo).toEqual(['content', 'tier', 'drop']);
  });
});
