import { prisma } from '@/lib/prisma';
import { getPlatformSales } from '@/lib/platform-sales';

/** The real numbers behind the admin dashboard and the admin analytics page. */

export const ADMIN_PERIODS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 } as const;
export type AdminPeriod = keyof typeof ADMIN_PERIODS;

export const isAdminPeriod = (value: unknown): value is AdminPeriod =>
  typeof value === 'string' && Object.hasOwn(ADMIN_PERIODS, value);

const DAY = 24 * 60 * 60 * 1000;

export interface AdminActivity {
  id: string;
  kind: 'signup' | 'upload' | 'report';
  text: string;
  href: string | null;
  createdAt: string;
}

export async function getAdminOverview(now = new Date()) {
  const week = new Date(now.getTime() - 7 * DAY);
  const month = new Date(now.getTime() - 30 * DAY);
  const latest = { orderBy: { createdAt: 'desc' }, take: 5 } as const;

  const [
    roles,
    newUsers,
    bannedUsers,
    contentItems,
    newContent,
    awaitingReview,
    openReports,
    activeMemberships,
    salesTotal,
    salesMonth,
    signups,
    uploads,
    reports,
  ] = await Promise.all([
    prisma.users.groupBy({ by: ['role'], _count: { _all: true } }),
    prisma.users.count({ where: { createdAt: { gte: week } } }),
    prisma.users.count({ where: { status: 'BANNED' } }),
    prisma.content.count(),
    prisma.content.count({ where: { createdAt: { gte: week } } }),
    prisma.content.count({ where: { status: { in: ['PENDING_REVIEW', 'UNDER_REVIEW'] } } }),
    prisma.reports.count({ where: { status: { in: ['PENDING', 'REVIEWING'] } } }),
    prisma.subscriptions.count({ where: { status: 'ACTIVE' } }),
    getPlatformSales(),
    getPlatformSales(month),
    prisma.users.findMany({
      ...latest,
      select: { id: true, displayName: true, role: true, createdAt: true },
    }),
    prisma.content.findMany({
      ...latest,
      select: { id: true, title: true, createdAt: true, users: { select: { displayName: true } } },
    }),
    prisma.reports.findMany({
      ...latest,
      select: { id: true, reason: true, targetType: true, createdAt: true },
    }),
  ]);

  const inRole = (role: string) => roles.find(row => row.role === role)?._count._all ?? 0;
  const activity: AdminActivity[] = [
    ...signups.map(row => ({
      id: `signup-${row.id}`,
      kind: 'signup' as const,
      text: `${row.displayName} joined as ${row.role === 'FAN' ? 'a' : 'an'} ${row.role.toLowerCase()}`,
      href: null,
      createdAt: row.createdAt.toISOString(),
    })),
    ...uploads.map(row => ({
      id: `upload-${row.id}`,
      kind: 'upload' as const,
      text: `${row.users.displayName} uploaded "${row.title}"`,
      href: '/admin/content',
      createdAt: row.createdAt.toISOString(),
    })),
    ...reports.map(row => ({
      id: `report-${row.id}`,
      kind: 'report' as const,
      text: `New report: ${row.reason.toLowerCase().replace(/_/g, ' ')} (${row.targetType.toLowerCase()})`,
      href: '/admin/moderation',
      createdAt: row.createdAt.toISOString(),
    })),
  ]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 10);

  return {
    users: roles.reduce((sum, row) => sum + row._count._all, 0),
    artists: inRole('ARTIST'),
    fans: inRole('FAN'),
    newUsers,
    bannedUsers,
    contentItems,
    newContent,
    awaitingReview,
    openReports,
    activeMemberships,
    salesTotal,
    salesMonth,
    activity,
  };
}

export async function getAdminAnalytics(period: AdminPeriod, now = new Date()) {
  const since = new Date(now.getTime() - ADMIN_PERIODS[period] * DAY);
  const during = { createdAt: { gte: since } };

  const [
    sales,
    newArtists,
    newFans,
    newMemberships,
    endedMemberships,
    uploads,
    comments,
    invoices,
    purchases,
  ] = await Promise.all([
    getPlatformSales(since),
    prisma.users.count({ where: { ...during, role: 'ARTIST' } }),
    prisma.users.count({ where: { ...during, role: 'FAN' } }),
    prisma.subscriptions.count({ where: during }),
    prisma.subscriptions.count({ where: { status: 'CANCELED', updatedAt: { gte: since } } }),
    prisma.content.groupBy({ by: ['type'], where: during, _count: { _all: true } }),
    prisma.comments.count({ where: during }),
    prisma.$queryRaw<{ artistId: string; amount: number }[]>`
      SELECT s."artistId", SUM(i.amount)::float AS amount
      FROM invoices i JOIN subscriptions s ON s.id = i."subscriptionId"
      WHERE i.status = 'PAID' AND i."paidAt" >= ${since}
      GROUP BY s."artistId"`,
    prisma.purchases.groupBy({
      by: ['artistId'],
      where: { status: 'PAID', paidAt: { gte: since } },
      _sum: { amount: true },
    }),
  ]);

  const perArtist = new Map<string, number>();
  const add = (id: string, amount: number) => perArtist.set(id, (perArtist.get(id) ?? 0) + amount);
  invoices.forEach(row => add(row.artistId, Number(row.amount)));
  purchases.forEach(row => add(row.artistId, Number(row._sum.amount ?? 0)));
  const top = [...perArtist].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const names = await prisma.users.findMany({
    where: { id: { in: top.map(([id]) => id) } },
    select: { id: true, displayName: true },
  });

  return {
    sales,
    newArtists,
    newFans,
    newMemberships,
    endedMemberships,
    comments,
    uploads: uploads
      .map(row => ({ type: row.type.toLowerCase(), count: row._count._all }))
      .sort((a, b) => b.count - a.count),
    topArtists: top.map(([id, amount]) => ({
      id,
      name: names.find(row => row.id === id)?.displayName ?? 'Closed account',
      amount,
    })),
  };
}
