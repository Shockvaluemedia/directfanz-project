import { prisma } from '@/lib/prisma';

/**
 * Membership: one cheap monthly tier per artist (about $3), giving early
 * access to drops (presales) and a member discount on drops. It reuses the
 * tiers and subscriptions tables and the existing subscription checkout.
 */

export class MembershipError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'MembershipError';
  }
}

/**
 * An artist has one active membership tier. Refuses opening (or reactivating)
 * another while one is active. Older extra tiers stay as they are.
 */
export async function assertNoOtherActiveTier(artistId: string, exceptTierId?: string) {
  const active = await prisma.tiers.findFirst({
    where: {
      artistId,
      isActive: true,
      ...(exceptTierId ? { id: { not: exceptTierId } } : {}),
    },
    select: { id: true },
  });
  if (active) {
    throw new MembershipError(
      'You already have an active membership. Edit it, or turn it off before adding another.',
      409
    );
  }
}

/**
 * The Stripe account whose billing portal a fan may open for an artist: read
 * from our database, never from the request, and only when the fan has (or
 * had) a membership with that artist.
 */
export async function getMemberPortalAccount(fanId: string, artistId: string): Promise<string> {
  const membership = await prisma.subscriptions.findFirst({
    where: { fanId, artistId },
    select: { id: true },
  });
  if (!membership) {
    throw new MembershipError('No membership with this artist', 404);
  }

  const artist = await prisma.artists.findUnique({
    where: { userId: artistId },
    select: { stripeAccountId: true },
  });
  if (!artist?.stripeAccountId) {
    throw new MembershipError('This artist is not set up for payments', 400);
  }
  return artist.stripeAccountId;
}

export interface FanMembership {
  id: string;
  artistId: string;
  artistName: string;
  avatar: string | null;
  tierName: string;
  /** Dollars a month. */
  amount: number;
  /** PAST_DUE: not canceled, but the last payment has not come through. */
  status: 'ACTIVE' | 'PAST_DUE' | 'ENDED';
  paidUntil: string;
  /** Set when the fan canceled: when it ends instead of renewing. */
  endsAt: string | null;
  /** Paid through Stripe, so there is a card and receipts to manage. */
  billed: boolean;
}

/** Every membership a fan has or had, current ones first. */
export async function getFanMemberships(fanId: string, now = new Date()): Promise<FanMembership[]> {
  const rows = await prisma.subscriptions.findMany({
    where: { fanId },
    orderBy: { createdAt: 'desc' },
    include: {
      tiers: {
        select: { name: true, users: { select: { id: true, displayName: true, avatar: true } } },
      },
    },
  });
  return rows
    .map(row => ({
      id: row.id,
      artistId: row.tiers.users.id,
      artistName: row.tiers.users.displayName,
      avatar: row.tiers.users.avatar,
      tierName: row.tiers.name,
      amount: Number(row.amount.toString()),
      status: membershipStatus(row, now),
      paidUntil: row.currentPeriodEnd.toISOString(),
      endsAt: row.cancelAt?.toISOString() ?? null,
      billed: !row.stripeSubscriptionId.startsWith('sim_'),
    }))
    .sort((a, b) => Number(a.status === 'ENDED') - Number(b.status === 'ENDED'));
}

function membershipStatus(
  row: { status: string; currentPeriodEnd: Date; cancelAt: Date | null },
  now: Date
): FanMembership['status'] {
  if (row.status === 'CANCELED' || row.status === 'INCOMPLETE_EXPIRED') return 'ENDED';
  if (row.cancelAt && row.cancelAt <= now) return 'ENDED';
  // Stripe still renews one whose time just ran out, so it can still be canceled.
  return row.status === 'ACTIVE' && row.currentPeriodEnd >= now ? 'ACTIVE' : 'PAST_DUE';
}

export interface ManagedMembership {
  id: string;
  name: string;
  description: string;
  price: number;
  isActive: boolean;
  members: number;
  /** Nobody ever joined and nothing is unlocked by it. */
  removable: boolean;
}

/** An artist's own memberships: the one on offer first, then the ones turned off. */
export async function getArtistMemberships(artistId: string): Promise<ManagedMembership[]> {
  const [rows, active] = await Promise.all([
    prisma.tiers.findMany({
      where: { artistId },
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      include: { _count: { select: { subscriptions: true, content: true } } },
    }),
    prisma.subscriptions.groupBy({
      by: ['tierId'],
      where: { artistId, status: 'ACTIVE' },
      _count: { _all: true },
    }),
  ]);
  const members = new Map(active.map(row => [row.tierId, row._count._all]));
  return rows.map(row => ({
    id: row.id,
    name: row.name,
    description: row.description,
    price: Number(row.minimumPrice.toString()),
    isActive: row.isActive,
    members: members.get(row.id) ?? 0,
    removable: row._count.subscriptions === 0 && row._count.content === 0,
  }));
}
