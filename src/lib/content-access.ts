import { isStorageRef } from '@/lib/storage/refs';
import { prisma } from './prisma';
import { releaseOnHold } from './see/eligibility';
import { UserRole, SubscriptionStatus } from '@/types/database';
// @ts-ignore - no type declarations available
import jwt from 'jsonwebtoken';

// Content access verification types
export interface ContentAccessResult {
  hasAccess: boolean;
  reason?:
    | 'public'
    | 'owner'
    | 'subscription'
    | 'purchase'
    | 'no_subscription'
    | 'invalid_tier'
    | 'rights_hold'
    | 'not_found';
  subscription?: {
    id: string;
    tierId: string;
    amount: number;
    status: SubscriptionStatus;
  };
}

export interface AccessToken {
  userId: string;
  contentId: string;
  exp: number;
  iat: number;
}

// Tier-based content gating logic
export async function checkContentAccess(
  userId: string,
  contentId: string
): Promise<ContentAccessResult> {
  try {
    // OPTIMIZED: Single query with all needed data to eliminate N+1 queries
    const contentWithUserAccess = await prisma.content.findUnique({
      where: { id: contentId },
      include: {
        users: {
          select: {
            id: true,
            displayName: true,
          },
        },
        drop_content: {
          select: {
            dropId: true,
            drops: { select: { seeRelease: { select: { releaseId: true, tenantRef: true } } } },
          },
        },
        tiers: {
          select: {
            id: true,
            name: true,
            minimumPrice: true,
            isActive: true,
            subscriptions: {
              where: {
                fanId: userId,
                status: SubscriptionStatus.ACTIVE,
                currentPeriodEnd: { gte: new Date() },
              },
              select: {
                id: true,
                tierId: true,
                amount: true,
                status: true,
              },
            },
          },
        },
      },
    });

    if (!contentWithUserAccess) {
      return { hasAccess: false, reason: 'not_found' };
    }

    // An admin took this down: only its artist can still open it, whatever its
    // tiers, visibility or earlier purchases say.
    if (contentWithUserAccess.status === 'REJECTED') {
      return contentWithUserAccess.artistId === userId
        ? { hasAccess: true, reason: 'owner' }
        : { hasAccess: false, reason: 'not_found' };
    }

    // Public content is accessible to everyone
    if (contentWithUserAccess.visibility === 'PUBLIC') {
      return { hasAccess: true, reason: 'public' };
    }

    // Content owner (artist) always has access
    if (contentWithUserAccess.artistId === userId) {
      return { hasAccess: true, reason: 'owner' };
    }

    const dropLinks: Array<{
      dropId: string;
      drops?: { seeRelease: { releaseId: string; tenantRef: string } | null } | null;
    }> = (contentWithUserAccess as any).drop_content ?? [];
    // A recording sold as a S.E.E. release is delivered only while Rights reports it cleared,
    // whichever purchase or membership unlocked it. Asked only once access is otherwise granted.
    const onHold = async () => {
      const holds = await Promise.all(dropLinks.map(link => releaseOnHold(link.drops?.seeRelease)));
      return holds.includes(true);
    };

    // A paid (unrefunded) purchase of any drop containing this content unlocks it for good.
    const dropIds = dropLinks.map(link => link.dropId);
    if (dropIds.length > 0) {
      const purchase = await prisma.purchases.findFirst({
        where: { fanId: userId, itemType: 'DROP', itemId: { in: dropIds }, status: 'PAID' },
        select: { id: true },
      });
      if (purchase) {
        if (await onHold()) return { hasAccess: false, reason: 'rights_hold' };
        return { hasAccess: true, reason: 'purchase' };
      }
    }

    // Check if user has subscription to any of the content's tiers
    const contentTiers = (contentWithUserAccess as any).tiers as Array<any>;
    if (contentTiers.length === 0) {
      // Content not assigned to any tier - only owner can access
      return { hasAccess: false, reason: 'no_subscription' };
    }

    // Check access in memory - no additional DB queries needed
    for (const tier of contentTiers) {
      if (tier.isActive && tier.subscriptions.length > 0) {
        if (await onHold()) return { hasAccess: false, reason: 'rights_hold' };
        const subscription = tier.subscriptions[0]; // User can only have one active subscription per tier
        return {
          hasAccess: true,
          reason: 'subscription',
          subscription: {
            id: subscription.id,
            tierId: subscription.tierId,
            amount: Number(subscription.amount),
            status: subscription.status as SubscriptionStatus,
          },
        };
      }
    }

    return { hasAccess: false, reason: 'no_subscription' };
  } catch (error) {
    console.error('Content access check error:', error);
    return { hasAccess: false, reason: 'not_found' };
  }
}

// Generate secure access token for content delivery
export function generateAccessToken(userId: string, contentId: string): string {
  const payload = {
    userId,
    contentId,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60, // 1 hour expiration
  };

  return jwt.sign(payload, process.env.NEXTAUTH_SECRET!, {
    algorithm: 'HS256',
  });
}

// Verify access token
export function verifyAccessToken(token: string): AccessToken | null {
  try {
    const decoded = jwt.verify(token, process.env.NEXTAUTH_SECRET!) as AccessToken;
    return decoded;
  } catch (error) {
    console.error('Access token verification error:', error);
    return null;
  }
}

/**
 * Shapes a content row for a client. The raw storage URL is permanent and
 * public, so it is only exposed for public content or to the owner; everyone
 * else gets the gated app URLs, which check access on every request.
 *
 * A private S3 reference (s3://...) is never a browser URL, so where the raw
 * value would have been exposed the client gets the app route instead, and a
 * stored S3 thumbnail becomes the thumbnail route.
 */
export function withClientMediaUrls<
  T extends { id: string; fileUrl: string; visibility: string; artistId: string },
>(row: T, viewerId: string | null) {
  const { fileUrl, ...rest } = row;
  const exposeRaw = row.visibility === 'PUBLIC' || row.artistId === viewerId;
  const streamUrl = `/api/content/${row.id}/stream`;
  const thumbnail = (row as { thumbnailUrl?: unknown }).thumbnailUrl;
  return {
    ...rest,
    ...(typeof thumbnail === 'string' && isStorageRef(thumbnail)
      ? { thumbnailUrl: `/api/content/${row.id}/thumbnail` }
      : {}),
    ...(exposeRaw ? { fileUrl: isStorageRef(fileUrl) ? streamUrl : fileUrl } : {}),
    streamUrl,
    downloadUrl: `/api/content/${row.id}/download`,
  };
}

// Get user's accessible content for an artist
export async function getUserAccessibleContent(
  userId: string,
  artistId: string,
  options: {
    page?: number;
    limit?: number;
    type?: string;
  } = {}
): Promise<{
  content: any[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}> {
  const { page = 1, limit = 20, type } = options;
  const skip = (page - 1) * limit;

  // Get user's active subscriptions for this artist
  const userSubscriptions = await prisma.subscriptions.findMany({
    where: {
      fanId: userId,
      artistId,
      status: SubscriptionStatus.ACTIVE,
      currentPeriodEnd: {
        gte: new Date(),
      },
    },
    select: {
      tierId: true,
    },
  });

  const subscribedTierIds = userSubscriptions.map(sub => sub.tierId);

  // Build content query
  const where: any = {
    artistId,
    status: { not: 'REJECTED' },
    OR: [
      { visibility: 'PUBLIC' },
      {
        tiers: {
          some: {
            id: { in: subscribedTierIds },
            isActive: true,
          },
        },
      },
    ],
  };

  if (type && ['AUDIO', 'VIDEO', 'IMAGE', 'DOCUMENT'].includes(type)) {
    where.type = type;
  }

  const [content, total] = await Promise.all([
    prisma.content.findMany({
      where,
      include: {
        tiers: {
          select: {
            id: true,
            name: true,
            minimumPrice: true,
          },
        },
        users: {
          select: {
            id: true,
            displayName: true,
            avatar: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.content.count({ where }),
  ]);

  return {
    content: content.map((item: any) => ({
      ...withClientMediaUrls(item, userId),
      tiers: (item.tiers || []).map((tier: any) => ({
        ...tier,
        minimumPrice: Number(tier.minimumPrice),
      })),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

// Check if user can access specific tier content
export async function checkTierAccess(userId: string, tierId: string): Promise<boolean> {
  try {
    const subscription = await prisma.subscriptions.findFirst({
      where: {
        fanId: userId,
        tierId,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: {
          gte: new Date(),
        },
      },
    });

    return !!subscription;
  } catch (error) {
    console.error('Tier access check error:', error);
    return false;
  }
}

// Get content access summary for a user
export async function getContentAccessSummary(
  userId: string,
  artistId: string
): Promise<{
  totalContent: number;
  accessibleContent: number;
  publicContent: number;
  gatedContent: number;
  subscriptions: Array<{
    tierId: string;
    tierName: string;
    contentCount: number;
  }>;
}> {
  try {
    // Get all content for the artist
    const [totalContent, publicContent] = await Promise.all([
      prisma.content.count({
        where: { artistId },
      }),
      prisma.content.count({
        where: { artistId, visibility: 'PUBLIC' },
      }),
    ]);

    // Get user's subscriptions
    const userSubscriptions = await prisma.subscriptions.findMany({
      where: {
        fanId: userId,
        artistId,
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: {
          gte: new Date(),
        },
      },
      include: {
        tiers: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    const subscribedTierIds = userSubscriptions.map(sub => sub.tierId);

    // Get accessible gated content count
    const accessibleGatedContent = await prisma.content.count({
      where: {
        artistId,
        visibility: { not: 'PUBLIC' },
        tiers: {
          some: {
            id: { in: subscribedTierIds },
            isActive: true,
          },
        },
      },
    });

    // Get content count per subscribed tier
    const subscriptionSummary = await Promise.all(
      userSubscriptions.map(async sub => {
        const contentCount = await prisma.content.count({
          where: {
            artistId,
            tiers: {
              some: {
                id: sub.tierId,
                isActive: true,
              },
            },
          },
        });

        return {
          tierId: sub.tierId,
          tierName: (sub as any).tiers.name,
          contentCount,
        };
      })
    );

    return {
      totalContent,
      accessibleContent: publicContent + accessibleGatedContent,
      publicContent,
      gatedContent: totalContent - publicContent,
      subscriptions: subscriptionSummary,
    };
  } catch (error) {
    console.error('Content access summary error:', error);
    return {
      totalContent: 0,
      accessibleContent: 0,
      publicContent: 0,
      gatedContent: 0,
      subscriptions: [],
    };
  }
}
