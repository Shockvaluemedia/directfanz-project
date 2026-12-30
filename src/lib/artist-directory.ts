import { prisma } from '@/lib/prisma';
import { simulatedSubscriptionsEnabled } from '@/lib/subscription-mode';

export interface DirectoryArtist {
  id: string;
  displayName: string;
  avatar: string | null;
  bio: string | null;
  /** The lowest monthly membership price, in dollars. */
  fromPrice: number;
}

const DIRECTORY_LIMIT = 60;

/**
 * Artists a fan can join right now: active accounts with a membership on
 * offer. Until payments are set up, artists who have not connected a payout
 * account are listed too (the same rule as /api/fan/artists).
 */
export async function listArtists(search = ''): Promise<DirectoryArtist[]> {
  const term = search.trim();
  const contains = { contains: term, mode: 'insensitive' as const };
  const rows = await prisma.users.findMany({
    where: {
      role: 'ARTIST',
      status: 'ACTIVE',
      tiers: { some: { isActive: true } },
      ...(simulatedSubscriptionsEnabled() ? {} : { artists: { isStripeOnboarded: true } }),
      ...(term ? { OR: [{ displayName: contains }, { bio: contains }] } : {}),
    },
    orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    take: DIRECTORY_LIMIT,
    select: {
      id: true,
      displayName: true,
      avatar: true,
      bio: true,
      tiers: {
        where: { isActive: true },
        orderBy: { minimumPrice: 'asc' },
        take: 1,
        select: { minimumPrice: true },
      },
    },
  });
  return rows.map(({ tiers, ...artist }) => ({
    ...artist,
    fromPrice: Number(tiers[0].minimumPrice.toString()),
  }));
}
