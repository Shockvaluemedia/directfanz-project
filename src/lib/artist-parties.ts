import { prisma } from '@/lib/prisma';
import { isTicketed, parseTierIds } from '@/lib/stream-access';

/** An artist's own live streams and listening parties, for the page that schedules them. */

/** Who gets in: everyone, members, or fans with a ticket. */
export type PartyAccess = 'EVERYONE' | 'MEMBERS' | 'TICKET';

export interface ManagedParty {
  id: string;
  title: string;
  description: string;
  status: 'SCHEDULED' | 'LIVE' | 'ENDED' | 'CANCELLED';
  scheduledAt: string | null;
  access: PartyAccess;
  price: number | null;
  tierIds: string[];
  /** Paid tickets. */
  ticketsSold: number;
  /** Someone holds a ticket or is paying for one, so it is canceled, not deleted. */
  hasHeldTickets: boolean;
  viewers: number;
}

/** Tickets that are paid, being paid or under review: the party can't vanish from under them. */
export const heldTickets = (streamIds: string[]) => ({
  itemType: 'LIVE_STREAM_TICKET',
  itemId: { in: streamIds },
  status: { in: ['PENDING', 'PAID', 'REVIEW'] },
});

export async function getArtistParties(artistId: string): Promise<ManagedParty[]> {
  const rows = await prisma.live_streams.findMany({
    where: { artistId },
    orderBy: [{ createdAt: 'desc' }],
    take: 100,
    include: { _count: { select: { stream_viewers: true } } },
  });
  const tickets = rows.length
    ? await prisma.purchases.groupBy({
        by: ['itemId', 'status'],
        where: heldTickets(rows.map(row => row.id)),
        _count: { _all: true },
      })
    : [];
  const held = new Set(tickets.map(ticket => ticket.itemId));
  const sold = new Map(
    tickets
      .filter(ticket => ticket.status === 'PAID')
      .map(ticket => [ticket.itemId, ticket._count._all])
  );

  return rows.map(row => ({
    id: row.id,
    title: row.title,
    description: row.description ?? '',
    status: row.status as ManagedParty['status'],
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    access: isTicketed(row) ? 'TICKET' : row.isPublic ? 'EVERYONE' : 'MEMBERS',
    price: isTicketed(row) ? Number(row.paymentAmount) : null,
    tierIds: parseTierIds(row.tierIds),
    ticketsSold: sold.get(row.id) ?? 0,
    hasHeldTickets: held.has(row.id),
    viewers: row._count.stream_viewers,
  }));
}
