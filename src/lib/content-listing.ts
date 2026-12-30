import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { isStorageRef } from '@/lib/storage/refs';

/** Uploads as a fan sees them in a list: what can be opened, and what is for members. */

export interface ContentListing {
  id: string;
  title: string;
  type: string;
  artistName: string;
  /** An address the viewer may load, or null when there is no picture to show. */
  poster: string | null;
  createdAt: string;
  /** Only for members, and the viewer is not one. */
  locked: boolean;
}

export const CONTENT_TYPES = ['AUDIO', 'VIDEO', 'IMAGE', 'DOCUMENT'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export type FeedTab = 'members' | 'new';

export interface FeedQuery {
  tab: FeedTab;
  type: ContentType | null;
  search: string;
  page: number;
}

export const FEED_PAGE_SIZE = 12;

const select = {
  id: true,
  title: true,
  type: true,
  thumbnailUrl: true,
  visibility: true,
  createdAt: true,
  users: { select: { displayName: true } },
  tiers: { where: { isActive: true }, select: { id: true } },
} satisfies Prisma.contentSelect;

type Row = Prisma.contentGetPayload<{ select: typeof select }>;

function toListing(row: Row, tierIds: Set<string>): ContentListing {
  const locked = row.visibility !== 'PUBLIC' && !row.tiers.some(tier => tierIds.has(tier.id));
  // An image's thumbnail is a small copy of the image itself, so a locked one
  // stays hidden.
  const poster = locked && row.type === 'IMAGE' ? null : row.thumbnailUrl;
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    artistName: row.users.displayName,
    poster: poster && isStorageRef(poster) ? `/api/content/${row.id}/thumbnail` : poster,
    createdAt: row.createdAt.toISOString(),
    locked,
  };
}

/** The memberships a fan has paid for right now, the same rule as opening content. */
async function paidMemberships(fanId: string | null, artistId?: string) {
  if (!fanId) return [];
  return prisma.subscriptions.findMany({
    where: {
      fanId,
      status: 'ACTIVE',
      currentPeriodEnd: { gte: new Date() },
      ...(artistId ? { artistId } : {}),
    },
    select: { artistId: true, tierId: true },
  });
}

// Never lists what an admin took down or a closed account's uploads.
const listed: Prisma.contentWhereInput = {
  status: { not: 'REJECTED' },
  users: { status: 'ACTIVE' },
};

/** An artist's newest uploads for their page. Private ones are left out. */
export async function getArtistListing(
  artistId: string,
  viewerId: string | null,
  take = 12
): Promise<ContentListing[]> {
  const [memberships, rows] = await Promise.all([
    paidMemberships(viewerId, artistId),
    prisma.content.findMany({
      where: {
        ...listed,
        artistId,
        OR: [
          { visibility: 'PUBLIC' },
          { visibility: { not: 'PRIVATE' }, tiers: { some: { isActive: true } } },
        ],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take,
      select,
    }),
  ]);
  const tierIds = new Set(memberships.map(membership => membership.tierId));
  return rows.map(row => toListing(row, tierIds));
}

/** A fan's feed: everything they can open from artists they support, or what is new for everyone. */
export async function getFeed(
  fanId: string,
  { tab, type, search, page }: FeedQuery
): Promise<{ items: ContentListing[]; total: number; memberships: number }> {
  const memberships = await paidMemberships(fanId);
  const tierIds = memberships.map(membership => membership.tierId);
  const contains = { contains: search, mode: 'insensitive' as const };
  const where: Prisma.contentWhereInput = {
    ...listed,
    ...(type ? { type } : {}),
    AND: [
      tab === 'members'
        ? {
            artistId: { in: memberships.map(membership => membership.artistId) },
            OR: [
              { visibility: 'PUBLIC' },
              { tiers: { some: { id: { in: tierIds }, isActive: true } } },
            ],
          }
        : { visibility: 'PUBLIC' },
      search ? { OR: [{ title: contains }, { description: contains }, { tags: contains }] } : {},
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.content.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * FEED_PAGE_SIZE,
      take: FEED_PAGE_SIZE,
      select,
    }),
    prisma.content.count({ where }),
  ]);
  const unlocked = new Set(tierIds);
  return {
    items: rows.map(row => toListing(row, unlocked)),
    total,
    memberships: memberships.length,
  };
}
