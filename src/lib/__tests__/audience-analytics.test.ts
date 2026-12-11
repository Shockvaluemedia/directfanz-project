jest.mock('@/lib/prisma', () => ({
  prisma: {
    invoices: { findMany: jest.fn(), aggregate: jest.fn() },
    purchases: { findMany: jest.fn(), aggregate: jest.fn() },
    subscriptions: { count: jest.fn(), findMany: jest.fn() },
    content_views: { findMany: jest.fn(), aggregate: jest.fn() },
    content_likes: { findMany: jest.fn(), count: jest.fn() },
    content: { count: jest.fn(), findMany: jest.fn() },
  },
}));

import { prisma } from '@/lib/prisma';
import {
  dayKeys,
  getAudienceAnalytics,
  getWindow,
  percentChange,
} from '@/lib/audience-analytics';

const p = prisma as any;
const NOW = new Date('2026-12-11T12:00:00Z');
const d = (s: string) => new Date(`${s}T10:00:00Z`);

function setup() {
  p.invoices.findMany.mockResolvedValue([
    { amount: '10.00', paidAt: d('2026-12-05') },
    { amount: '5.50', paidAt: d('2026-12-10') },
  ]);
  p.invoices.aggregate.mockResolvedValue({ _sum: { amount: '8.00' } });
  p.purchases.findMany.mockResolvedValue([
    { amount: '20.00', paidAt: d('2026-12-05'), itemType: 'DROP', itemId: 'drop1' },
  ]);
  p.purchases.aggregate.mockResolvedValue({ _sum: { amount: null } });
  // Subscriptions: 2 running when the window opened, 2 joined, 1 canceled and
  // 1 lapsed on a failed payment, so 2 are active now.
  p.subscriptions.count.mockResolvedValueOnce(2).mockResolvedValueOnce(2);
  p.subscriptions.findMany
    .mockResolvedValueOnce([{ createdAt: d('2026-12-05') }, { createdAt: d('2026-12-06') }])
    .mockResolvedValueOnce([
      { updatedAt: d('2026-12-07'), status: 'CANCELED' },
      { updatedAt: d('2026-12-08'), status: 'PAST_DUE' },
    ]);
  p.content_views.findMany.mockResolvedValue([
    { contentId: 'c1', viewCount: 4, createdAt: d('2026-12-05') },
    { contentId: 'c2', viewCount: 6, createdAt: d('2026-12-06') },
    { contentId: 'c1', viewCount: 10, createdAt: d('2026-12-09') },
  ]);
  p.content_views.aggregate.mockResolvedValue({ _sum: { viewCount: 10 } });
  p.content_likes.findMany.mockResolvedValue([
    { contentId: 'c2', createdAt: d('2026-12-06') },
    { contentId: 'c1', createdAt: d('2026-12-09') },
  ]);
  p.content_likes.count.mockResolvedValue(0);
  p.content.count.mockResolvedValue(7);
  p.content.findMany.mockResolvedValue([
    { id: 'c2', title: 'Second', type: 'VIDEO' },
    { id: 'c1', title: 'First', type: 'AUDIO' },
  ]);
}

describe('audience analytics', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    setup();
  });

  it('builds windows of the right length', () => {
    const w = getWindow('7d', NOW);
    expect(w.end).toEqual(NOW);
    // Seven whole UTC days, today included, starting at midnight.
    expect(w.start.toISOString()).toBe('2026-12-05T00:00:00.000Z');
    expect(w.previousStart.toISOString()).toBe('2026-11-28T00:00:00.000Z');
    expect(dayKeys(w.start, w.end)).toHaveLength(7);
  });

  it('computes percent change without dividing by zero', () => {
    expect(percentChange(0, 0)).toBe(0);
    expect(percentChange(5, 0)).toBe(100);
    expect(percentChange(15, 10)).toBe(50);
    expect(percentChange(5, 10)).toBe(-50);
  });

  it('reports only stored numbers for one artist', async () => {
    const a = await getAudienceAnalytics('artist1', '7d', NOW);

    expect(a.revenue.subscriptionRevenue).toBe(15.5);
    expect(a.revenue.oneTimeRevenue).toBe(20);
    expect(a.revenue.current).toBe(35.5);
    expect(a.revenue.previous).toBe(8);

    expect(a.subscribers).toMatchObject({
      current: 2,
      previous: 2,
      growth: 0,
      newInPeriod: 2,
      canceledInPeriod: 1,
      lapsedInPeriod: 1,
    });

    expect(a.content).toMatchObject({
      totalViews: 20,
      totalLikes: 2,
      totalContent: 7,
      avgEngagement: 10,
      viewsChange: 100,
      likesChange: 100,
      // 0 likes on 10 views before (0%) -> 10% now.
      engagementChange: 100,
    });

    expect(a.demographics).toEqual({ locations: [], devices: [], ageGroups: [] });
    expect(a.notCollected).toEqual(['locations', 'devices', 'ageGroups']);

    const dec5 = a.timeSeriesData.find(r => r.date === '2026-12-05')!;
    expect(dec5).toEqual({ date: '2026-12-05', revenue: 30, subscribers: 3, views: 4, engagement: 0 });
    // The chart ends on the same number as the Subscribers card.
    const last = a.timeSeriesData[a.timeSeriesData.length - 1];
    expect(last.subscribers).toBe(a.subscribers.current);

    expect(a.topContent.map(c => c.id)).toEqual(['c1', 'c2']);
    expect(a.topContent[0]).toMatchObject({ title: 'First', views: 14, likes: 1, revenue: 0 });
  });

  it('compares engagement rates, not like counts', async () => {
    // Before: 1 like on 100 views (1%). Now: 2 likes on 40 views (5%).
    p.content_views.aggregate.mockResolvedValue({ _sum: { viewCount: 100 } });
    p.content_likes.count.mockResolvedValue(1);
    p.content_views.findMany.mockResolvedValue([
      { contentId: 'c1', viewCount: 40, createdAt: d('2026-12-05') },
    ]);
    const a = await getAudienceAnalytics('artist1', '7d', NOW);
    expect(a.content.avgEngagement).toBe(5);
    expect(a.content.likesChange).toBe(100); // 1 -> 2 likes
    expect(a.content.engagementChange).toBe(400); // 1% -> 5%
  });

  it('scopes every query to the artist', async () => {
    await getAudienceAnalytics('artist1', '30d', NOW);
    expect(p.invoices.findMany.mock.calls[0][0].where.subscriptions).toEqual({ artistId: 'artist1' });
    expect(p.purchases.findMany.mock.calls[0][0].where.artistId).toBe('artist1');
    expect(p.subscriptions.count.mock.calls[0][0].where.artistId).toBe('artist1');
    expect(p.content_views.findMany.mock.calls[0][0].where.content).toEqual({ artistId: 'artist1' });
    expect(p.content_likes.findMany.mock.calls[0][0].where.content).toEqual({ artistId: 'artist1' });
    expect(p.content.count.mock.calls[0][0].where).toEqual({ artistId: 'artist1' });
  });

  it('drops the artist filter for platform scope', async () => {
    await getAudienceAnalytics(null, '30d', NOW);
    expect(p.invoices.findMany.mock.calls[0][0].where.subscriptions).toBeUndefined();
    expect(p.purchases.findMany.mock.calls[0][0].where.artistId).toBeUndefined();
    expect(p.content.count.mock.calls[0][0].where).toEqual({});
  });
});
