import { prisma } from '@/lib/prisma';

/**
 * Audience analytics for the creator analytics page (/analytics, /api/analytics).
 *
 * Every number here comes from rows the platform already stores. Nothing is
 * estimated or invented: if a figure is not recorded (for example fan
 * location, device or age), it is returned empty and flagged in `notCollected`
 * so the page can say so instead of drawing made-up charts.
 *
 * Scope: pass an artist's user id for one artist, or `null` for the whole
 * platform (admins only; the route enforces that).
 *
 * Definitions (all in UTC, over whole UTC days; see getWindow):
 * - revenue: subscription invoices with status PAID and paidAt in the window,
 *   plus one-time purchases (drops, tickets) with status PAID and paidAt in the
 *   window. Gross, before the platform fee and Stripe fees. Refunded purchases
 *   are excluded because their status is no longer PAID.
 * - subscribers.current: memberships with status ACTIVE right now.
 * - subscribers.previous: memberships that were running at the start of the
 *   window: created before it and either still ACTIVE or last changed after it
 *   started. Status history is not stored, so this is the closest honest proxy.
 * - views: content_views rows (summing viewCount) first recorded in the window.
 * - likes: content_likes created in the window.
 * - leaving: subscriptions now in any status other than ACTIVE (CANCELED,
 *   PAST_DUE, ...), dated by updatedAt. The daily series subtracts them, so
 *   its last point matches the ACTIVE count. Every path that changes a status
 *   away from ACTIVE sets updatedAt (since this change).
 *   Every cancel path sets updatedAt when it cancels (since this change);
 *   cancellations recorded before that may carry an older date.
 * - Subscription revenue relies on invoice rows, which the Stripe webhook
 *   writes on invoice.payment_succeeded (since this change). Payments taken
 *   before that are not in the invoices table unless billing sync ran.
 */

export type AnalyticsTimeRange = '7d' | '30d' | '90d' | '1y';

const DAY_MS = 24 * 60 * 60 * 1000;
const RANGE_DAYS: Record<AnalyticsTimeRange, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '1y': 365,
};

export interface AudienceAnalytics {
  revenue: {
    current: number;
    previous: number;
    change: number;
    currency: string;
    subscriptionRevenue: number;
    oneTimeRevenue: number;
  };
  subscribers: {
    current: number;
    previous: number;
    change: number;
    growth: number;
    newInPeriod: number;
    canceledInPeriod: number;
    /** Left ACTIVE in the window without canceling (payment failed, unpaid). */
    lapsedInPeriod: number;
  };
  content: {
    totalViews: number;
    totalLikes: number;
    totalContent: number;
    avgEngagement: number;
    viewsChange: number;
    likesChange: number;
    /** Change in the engagement rate itself (likes per view), not in likes. */
    engagementChange: number;
  };
  demographics: {
    locations: Array<{ country: string; percentage: number; count: number }>;
    devices: Array<{ type: string; percentage: number; count: number }>;
    ageGroups: Array<{ range: string; percentage: number; count: number }>;
  };
  timeSeriesData: Array<{
    date: string;
    revenue: number;
    subscribers: number;
    views: number;
    engagement: number;
  }>;
  topContent: Array<{
    id: string;
    title: string;
    type: string;
    views: number;
    likes: number;
    revenue: number;
  }>;
  notCollected: string[];
}

/**
 * The reporting window: the last `days` whole UTC days, today included, up to
 * now. Windows start at UTC midnight because content views are stored as one
 * row per viewer, item and day (src/app/api/analytics/content/route.ts) whose
 * viewCount grows during that day; a boundary in the middle of a day would put
 * a whole day's views on the wrong side.
 */
export function getWindow(timeRange: AnalyticsTimeRange, now: Date = new Date()) {
  const days = RANGE_DAYS[timeRange] ?? RANGE_DAYS['30d'];
  const end = now;
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = new Date(todayStart - (days - 1) * DAY_MS);
  const previousStart = new Date(start.getTime() - days * DAY_MS);
  return { days, start, end, previousStart };
}

/** Percent change from previous to current, rounded to one decimal. */
export function percentChange(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 100 : 0;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === 'number' ? value : Number(String(value));
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** UTC day keys from start's day through end's day, inclusive. */
export function dayKeys(start: Date, end: Date): string[] {
  const keys: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
  const last = dayKey(end);
  for (let i = 0; i < 400; i++) {
    const key = dayKey(cursor);
    keys.push(key);
    if (key >= last) break;
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

export async function getAudienceAnalytics(
  artistId: string | null,
  timeRange: AnalyticsTimeRange,
  now: Date = new Date()
): Promise<AudienceAnalytics> {
  const { start, end, previousStart } = getWindow(timeRange, now);
  const byArtist = artistId ? { artistId } : {};
  // A company is paid for the releases it sells, so they are not the artist's revenue.
  const ownSales = artistId ? { artistId, sellerCompanyId: null } : {};
  const subRelation = artistId ? { subscriptions: { artistId } } : {};
  const contentRelation = artistId ? { content: { artistId } } : {};

  const [
    invoices,
    previousInvoiceSum,
    purchases,
    previousPurchaseSum,
    activeNow,
    runningAtStart,
    newSubs,
    leftSubs,
    views,
    previousViewsSum,
    likes,
    previousLikes,
    totalContent,
  ] = await Promise.all([
    prisma.invoices.findMany({
      where: { ...subRelation, status: 'PAID', paidAt: { gte: start, lte: end } },
      select: { amount: true, paidAt: true },
    }),
    prisma.invoices.aggregate({
      where: { ...subRelation, status: 'PAID', paidAt: { gte: previousStart, lt: start } },
      _sum: { amount: true },
    }),
    prisma.purchases.findMany({
      where: { ...ownSales, status: 'PAID', paidAt: { gte: start, lte: end } },
      select: { amount: true, paidAt: true, itemType: true, itemId: true },
    }),
    prisma.purchases.aggregate({
      where: { ...ownSales, status: 'PAID', paidAt: { gte: previousStart, lt: start } },
      _sum: { amount: true },
    }),
    prisma.subscriptions.count({ where: { ...byArtist, status: 'ACTIVE' } }),
    prisma.subscriptions.count({
      where: {
        ...byArtist,
        createdAt: { lt: start },
        OR: [{ status: 'ACTIVE' }, { updatedAt: { gte: start } }],
      },
    }),
    prisma.subscriptions.findMany({
      where: { ...byArtist, createdAt: { gte: start, lte: end } },
      select: { createdAt: true },
    }),
    prisma.subscriptions.findMany({
      // Every membership that left ACTIVE in the window (canceled, past due,
      // unpaid...), dated by updatedAt, which the status-changing paths set.
      where: { ...byArtist, status: { not: 'ACTIVE' }, updatedAt: { gte: start, lte: end } },
      select: { updatedAt: true, status: true },
    }),
    prisma.content_views.findMany({
      where: { ...contentRelation, createdAt: { gte: start, lte: end } },
      select: { contentId: true, viewCount: true, createdAt: true },
    }),
    prisma.content_views.aggregate({
      where: { ...contentRelation, createdAt: { gte: previousStart, lt: start } },
      _sum: { viewCount: true },
    }),
    prisma.content_likes.findMany({
      where: { ...contentRelation, createdAt: { gte: start, lte: end } },
      select: { contentId: true, createdAt: true },
    }),
    prisma.content_likes.count({
      where: { ...contentRelation, createdAt: { gte: previousStart, lt: start } },
    }),
    prisma.content.count({ where: byArtist }),
  ]);

  // Revenue
  const subscriptionRevenue = invoices.reduce((s, i) => s + toNumber(i.amount), 0);
  const oneTimeRevenue = purchases.reduce((s, p) => s + toNumber(p.amount), 0);
  const currentRevenue = subscriptionRevenue + oneTimeRevenue;
  const previousRevenue =
    toNumber(previousInvoiceSum._sum.amount) + toNumber(previousPurchaseSum._sum.amount);

  // Content
  const totalViews = views.reduce((s, v) => s + (v.viewCount || 0), 0);
  const previousViews = previousViewsSum._sum.viewCount || 0;
  const totalLikes = likes.length;
  const engagementRate = (likesCount: number, viewCount: number) =>
    viewCount > 0 ? Math.round((likesCount / viewCount) * 1000) / 10 : 0;
  const avgEngagement = engagementRate(totalLikes, totalViews);
  const previousEngagement = engagementRate(previousLikes, previousViews);

  // Daily series
  const keys = dayKeys(start, end);
  const series = new Map(
    keys.map(k => [k, { revenue: 0, newSubs: 0, canceled: 0, views: 0, likes: 0 }])
  );
  const bump = (d: Date | null, field: 'revenue' | 'newSubs' | 'canceled' | 'views' | 'likes', by: number) => {
    if (!d) return;
    const row = series.get(dayKey(d));
    if (row) row[field] += by;
  };
  invoices.forEach(i => bump(i.paidAt, 'revenue', toNumber(i.amount)));
  purchases.forEach(p => bump(p.paidAt, 'revenue', toNumber(p.amount)));
  newSubs.forEach(s => bump(s.createdAt, 'newSubs', 1));
  leftSubs.forEach(s => bump(s.updatedAt, 'canceled', 1));
  views.forEach(v => bump(v.createdAt, 'views', v.viewCount || 0));
  likes.forEach(l => bump(l.createdAt, 'likes', 1));

  let running = runningAtStart;
  const timeSeriesData = keys.map(date => {
    const row = series.get(date)!;
    running = Math.max(0, running + row.newSubs - row.canceled);
    return {
      date,
      revenue: round2(row.revenue),
      subscribers: running,
      views: row.views,
      engagement: row.likes,
    };
  });

  // Top content by views in the window
  const perContent = new Map<string, { views: number; likes: number }>();
  views.forEach(v => {
    const row = perContent.get(v.contentId) || { views: 0, likes: 0 };
    row.views += v.viewCount || 0;
    perContent.set(v.contentId, row);
  });
  likes.forEach(l => {
    const row = perContent.get(l.contentId) || { views: 0, likes: 0 };
    row.likes += 1;
    perContent.set(l.contentId, row);
  });
  const topIds = Array.from(perContent.entries())
    .sort(([, a], [, b]) => b.views - a.views || b.likes - a.likes)
    .slice(0, 5)
    .map(([id]) => id);
  const topRows = topIds.length
    ? await prisma.content.findMany({
        where: { id: { in: topIds } },
        select: { id: true, title: true, type: true },
      })
    : [];
  const titleById = new Map(topRows.map(c => [c.id, c]));
  const topContent = topIds
    .filter(id => titleById.has(id))
    .map(id => {
      const c = titleById.get(id)!;
      const m = perContent.get(id)!;
      // Content is unlocked by memberships, not sold one by one, so no
      // per-item revenue is recorded for it.
      return { id, title: c.title, type: c.type, views: m.views, likes: m.likes, revenue: 0 };
    });

  return {
    revenue: {
      current: round2(currentRevenue),
      previous: round2(previousRevenue),
      change: percentChange(currentRevenue, previousRevenue),
      currency: 'USD',
      subscriptionRevenue: round2(subscriptionRevenue),
      oneTimeRevenue: round2(oneTimeRevenue),
    },
    subscribers: {
      current: activeNow,
      previous: runningAtStart,
      change: percentChange(activeNow, runningAtStart),
      growth: activeNow - runningAtStart,
      newInPeriod: newSubs.length,
      canceledInPeriod: leftSubs.filter(s => s.status === 'CANCELED').length,
      lapsedInPeriod: leftSubs.filter(s => s.status !== 'CANCELED').length,
    },
    content: {
      totalViews,
      totalLikes,
      totalContent,
      avgEngagement,
      viewsChange: percentChange(totalViews, previousViews),
      likesChange: percentChange(totalLikes, previousLikes),
      engagementChange: percentChange(avgEngagement, previousEngagement),
    },
    demographics: { locations: [], devices: [], ageGroups: [] },
    timeSeriesData,
    topContent,
    notCollected: ['locations', 'devices', 'ageGroups'],
  };
}
