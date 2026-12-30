import { parseStoredTags } from '@/lib/content-tags';
import { prisma } from '@/lib/prisma';

/** An artist's own uploads, for the pages that add, edit and remove them. */

export const CONTENT_PAGE_SIZE = 20;
export const CONTENT_TYPES = ['AUDIO', 'VIDEO', 'IMAGE', 'DOCUMENT'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

/** Who can open it: everyone, members, or only the artist and people who buy a drop with it. */
export type Audience = 'PUBLIC' | 'SUBSCRIBERS_ONLY' | 'PRIVATE';

export interface TierOption {
  id: string;
  name: string;
}

export interface ManagedContent {
  id: string;
  title: string;
  description: string;
  type: string;
  thumbnailUrl: string | null;
  audience: Audience;
  tierIds: string[];
  tags: string[];
  views: number;
  likes: number;
  dropCount: number;
  /** An admin took it down; only the artist can still open it. */
  removed: boolean;
  createdAt: string;
}

export function getArtistTiers(artistId: string): Promise<TierOption[]> {
  return prisma.tiers.findMany({
    where: { artistId, isActive: true },
    orderBy: { minimumPrice: 'asc' },
    select: { id: true, name: true },
  });
}

function toAudience(visibility: string, tierCount: number): Audience {
  if (visibility === 'PUBLIC') return 'PUBLIC';
  // Older rows can be PRIVATE or TIER_LOCKED and still be unlocked by a tier.
  return tierCount > 0 ? 'SUBSCRIBERS_ONLY' : 'PRIVATE';
}

export async function getArtistContent(
  artistId: string,
  { search, type, page }: { search: string; type: ContentType | null; page: number }
): Promise<{ items: ManagedContent[]; total: number }> {
  const where = {
    artistId,
    ...(type ? { type } : {}),
    ...(search
      ? {
          OR: [
            { title: { contains: search, mode: 'insensitive' as const } },
            { description: { contains: search, mode: 'insensitive' as const } },
            { tags: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.content.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * CONTENT_PAGE_SIZE,
      take: CONTENT_PAGE_SIZE,
      include: { tiers: { select: { id: true } }, _count: { select: { drop_content: true } } },
    }),
    prisma.content.count({ where }),
  ]);

  return {
    total,
    items: rows.map(row => ({
      id: row.id,
      title: row.title,
      description: row.description ?? '',
      type: row.type,
      thumbnailUrl: row.thumbnailUrl,
      audience: toAudience(row.visibility, row.tiers.length),
      tierIds: row.tiers.map(tier => tier.id),
      tags: parseStoredTags(row.tags),
      views: row.totalViews,
      likes: row.totalLikes,
      dropCount: row._count.drop_content,
      removed: row.status === 'REJECTED',
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
