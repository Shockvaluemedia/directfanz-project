import { getAudienceAnalytics } from '@/lib/audience-analytics';
import { prisma } from '@/lib/prisma';

/** What an artist sees first: real totals, what just happened and what to set up. */

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const ACTIVITY_LIMIT = 8;

export interface OverviewActivity {
  id: string;
  text: string;
  at: string;
  href: string | null;
}

export interface ArtistOverview {
  members: number;
  newMembers: number;
  /** What fans paid in the last 30 days, before fees, and in the 30 days before that. */
  sales: number;
  previousSales: number;
  contentCount: number;
  views: number;
  unreadMessages: number;
  activity: OverviewActivity[];
  /** Setup steps not done yet, in the order they are worth doing. */
  todo: Array<'content' | 'tier' | 'drop' | 'payouts'>;
}

const SOLD: Record<string, string> = {
  DROP: 'bought a drop',
  LIVE_STREAM_TICKET: 'bought a listening party ticket',
  EVENT_TICKET: 'bought a show ticket',
};

export async function getArtistOverview(
  artistId: string,
  now: Date = new Date()
): Promise<ArtistOverview> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const [audience, unreadMessages, tiers, drops, seller, joined, sales, comments] =
    await Promise.all([
      getAudienceAnalytics(artistId, '30d', now),
      prisma.messages.count({ where: { recipientId: artistId, readAt: null } }),
      prisma.tiers.count({ where: { artistId, isActive: true } }),
      prisma.drops.count({ where: { artistId } }),
      prisma.artists.findUnique({
        where: { userId: artistId },
        select: { isStripeOnboarded: true },
      }),
      prisma.subscriptions.findMany({
        where: { artistId, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: ACTIVITY_LIMIT,
        select: {
          id: true,
          createdAt: true,
          users: { select: { displayName: true } },
          tiers: { select: { name: true } },
        },
      }),
      prisma.purchases.findMany({
        where: { artistId, status: 'PAID', paidAt: { gte: since } },
        orderBy: { paidAt: 'desc' },
        take: ACTIVITY_LIMIT,
        select: { id: true, fanId: true, itemType: true, paidAt: true },
      }),
      prisma.comments.findMany({
        where: { content: { artistId }, fanId: { not: artistId }, createdAt: { gte: since } },
        orderBy: { createdAt: 'desc' },
        take: ACTIVITY_LIMIT,
        select: {
          id: true,
          createdAt: true,
          contentId: true,
          users: { select: { displayName: true } },
          content: { select: { title: true } },
        },
      }),
    ]);

  const buyers = sales.length
    ? await prisma.users.findMany({
        where: { id: { in: sales.map(sale => sale.fanId) } },
        select: { id: true, displayName: true },
      })
    : [];
  const buyerName = new Map(buyers.map(buyer => [buyer.id, buyer.displayName]));

  const activity: OverviewActivity[] = [
    ...joined.map(sub => ({
      id: `member-${sub.id}`,
      text: `${sub.users.displayName} joined ${sub.tiers.name}`,
      at: sub.createdAt.toISOString(),
      href: null,
    })),
    ...sales.map(sale => ({
      id: `sale-${sale.id}`,
      text: `${buyerName.get(sale.fanId) ?? 'A fan'} ${SOLD[sale.itemType] ?? 'made a purchase'}`,
      at: (sale.paidAt ?? now).toISOString(),
      href: sale.itemType === 'DROP' ? '/dashboard/artist/reports' : null,
    })),
    ...comments.map(comment => ({
      id: `comment-${comment.id}`,
      text: `${comment.users.displayName} commented on ${comment.content.title}`,
      at: comment.createdAt.toISOString(),
      href: `/content/${comment.contentId}`,
    })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, ACTIVITY_LIMIT);

  const todo: ArtistOverview['todo'] = [];
  if (audience.content.totalContent === 0) todo.push('content');
  if (tiers === 0) todo.push('tier');
  if (drops === 0) todo.push('drop');
  if (!seller?.isStripeOnboarded) todo.push('payouts');

  return {
    members: audience.subscribers.current,
    newMembers: audience.subscribers.newInPeriod,
    sales: audience.revenue.current,
    previousSales: audience.revenue.previous,
    contentCount: audience.content.totalContent,
    views: audience.content.totalViews,
    unreadMessages,
    activity,
    todo,
  };
}
