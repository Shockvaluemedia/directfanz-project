import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { prisma } from '@/lib/prisma';
import { z } from 'zod';
import { idSchema } from '@/lib/validations';
import { logger } from '@/lib/logger';
import { FileUploader } from '@/lib/upload';
import { checkContentAccess, withClientMediaUrls } from '@/lib/content-access';
import { RIGHTS_HOLD_MESSAGE } from '@/lib/see/eligibility';
import { isStorageRef } from '@/lib/storage/refs';
import { parseStoredTags } from '@/lib/content-tags';
import { kindFromMetadata } from '@/lib/media-kinds';
import { deleteUnlockedContent, isReleaseMediaLockError } from '@/lib/see/media-lock';

const updateSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'TIER_LOCKED']).optional(),
  tierIds: z.array(idSchema).optional(),
  tags: z.array(z.string()).optional(),
});

// GET /api/content/[id] - Get single content item
export async function GET(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  return withApi(request, async req => {
    try {
      const contentId = params.id;

      // Fetch content with access check
      const content = await prisma.content.findUnique({
        where: { id: contentId },
        include: {
          users: {
            select: {
              id: true,
              displayName: true,
              avatar: true,
            },
          },
          tiers: {
            select: {
              id: true,
              name: true,
              minimumPrice: true,
            },
          },
          comments: {
            include: {
              users: {
                select: {
                  id: true,
                  displayName: true,
                  avatar: true,
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 10, // Latest 10 comments
          },
        },
      });

      if (!content) {
        return NextResponse.json({ error: 'Content not found' }, { status: 404 });
      }

      // One access rule for the JSON API and the media routes, so what this
      // endpoint says the viewer can see is exactly what /stream will serve.
      const access = await checkContentAccess(req.user.id, contentId);

      if (!access.hasAccess) {
        // Taken down by an admin: gone for everyone but its artist.
        if (content.status === 'REJECTED') {
          return NextResponse.json({ error: 'Content not found' }, { status: 404 });
        }
        // The row was loaded above, so not_found here means the access check
        // itself failed (checkContentAccess folds its errors into that reason).
        if (access.reason === 'not_found') {
          return NextResponse.json({ error: 'Failed to verify access' }, { status: 500 });
        }
        // Only a fan who already unlocked the item gets this reason, so say why it paused.
        if (access.reason === 'rights_hold') {
          return NextResponse.json(
            { error: RIGHTS_HOLD_MESSAGE, reason: access.reason },
            { status: 403 }
          );
        }
        // Private items belong to the owner alone: don't even confirm they exist.
        if (content.visibility === 'PRIVATE') {
          return NextResponse.json({ error: 'Content not found' }, { status: 404 });
        }
        // Locked: return the teaser without any media URLs or comments. Image
        // "thumbnails" are downscaled copies of the paid image, so those stay
        // hidden too.
        return NextResponse.json({
          success: true,
          data: {
            id: content.id,
            title: content.title,
            description: content.description,
            type: content.type,
            visibility: content.visibility,
            artistId: content.artistId,
            thumbnailUrl:
              content.type === 'IMAGE' || !content.thumbnailUrl
                ? null
                : isStorageRef(content.thumbnailUrl)
                  ? `/api/content/${content.id}/thumbnail`
                  : content.thumbnailUrl,
            tags: parseStoredTags(content.tags),
            duration: content.duration,
            kind: kindFromMetadata(content.metadata, content.type),
            createdAt: content.createdAt,
            totalViews: content.totalViews,
            totalLikes: content.totalLikes,
            users: content.users,
            tiers: content.tiers,
            hasAccess: false,
          },
        });
      }

      // Log content view for analytics
      if (req.user.role === 'FAN') {
        // We'll implement view tracking later in analytics
        logger.info('Content viewed', {
          contentId,
          viewerId: req.user.id,
          artistId: content.artistId,
        });
      }

      return NextResponse.json({
        success: true,
        data: {
          ...withClientMediaUrls(content, req.user.id),
          tags: parseStoredTags(content.tags),
          kind: kindFromMetadata(content.metadata, content.type),
          hasAccess: true,
        },
      });
    } catch (error) {
      logger.error(
        'Content fetch error',
        { userId: req.user?.id, contentId: params.id },
        error as Error
      );
      return NextResponse.json({ error: 'Failed to fetch content' }, { status: 500 });
    }
  });
}

// PUT /api/content/[id] - Update content
export async function PUT(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  return withApi(request, async req => {
    try {
      const contentId = params.id;

      // Check if content exists and user owns it
      const existingContent = await prisma.content.findUnique({
        where: { id: contentId },
        select: {
          id: true,
          artistId: true,
        },
      });

      if (!existingContent) {
        return NextResponse.json({ error: 'Content not found' }, { status: 404 });
      }

      if (existingContent.artistId !== req.user.id) {
        return NextResponse.json(
          { error: 'You can only update your own content' },
          { status: 403 }
        );
      }

      const body = await request.json();
      const validatedData = updateSchema.parse(body);

      // Validate tier ownership if specified
      if (validatedData.tierIds && validatedData.tierIds.length > 0) {
        const userTiers = await prisma.tiers.findMany({
          where: {
            id: { in: validatedData.tierIds },
            artistId: req.user.id,
            isActive: true,
          },
          select: { id: true },
        });

        if (userTiers.length !== validatedData.tierIds.length) {
          return NextResponse.json(
            { error: 'One or more specified tiers do not exist or are not owned by you' },
            { status: 400 }
          );
        }
      }

      // Prepare update data
      const updateData: any = {};

      if (validatedData.title !== undefined) {
        updateData.title = validatedData.title;
      }

      if (validatedData.description !== undefined) {
        updateData.description = validatedData.description;
      }

      if (validatedData.visibility !== undefined) {
        updateData.visibility = validatedData.visibility;
      }

      if (validatedData.tags !== undefined) {
        updateData.tags = JSON.stringify(validatedData.tags);
      }

      // Handle tier associations
      if (validatedData.tierIds !== undefined) {
        // First disconnect all existing tiers
        await prisma.content.update({
          where: { id: contentId },
          data: {
            tiers: {
              set: [], // Clear all existing connections
            },
          },
        });

        // Then connect new tiers
        updateData.tiers = {
          connect: validatedData.tierIds.map(id => ({ id })),
        };
      }

      // Update content
      const updatedContent = await prisma.content.update({
        where: { id: contentId },
        data: updateData,
        include: {
          users: {
            select: {
              id: true,
              displayName: true,
              avatar: true,
            },
          },
          tiers: {
            select: {
              id: true,
              name: true,
              minimumPrice: true,
            },
          },
        },
      });

      logger.info('Content updated', {
        contentId,
        userId: req.user.id,
        changes: Object.keys(updateData),
      });

      return NextResponse.json({
        success: true,
        message: 'Content updated successfully',
        data: {
          ...updatedContent,
          tags: JSON.parse(updatedContent.tags),
        },
      });
    } catch (error) {
      if (isReleaseMediaLockError(error)) {
        return NextResponse.json(
          { error: 'This media is part of a release order and cannot be changed or deleted' },
          { status: 409 }
        );
      }
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          {
            error: 'Invalid update data',
            details: error.issues,
          },
          { status: 400 }
        );
      }

      logger.error(
        'Content update error',
        { userId: req.user?.id, contentId: params.id },
        error as Error
      );
      return NextResponse.json({ error: 'Failed to update content' }, { status: 500 });
    }
  });
}

// DELETE /api/content/[id] - Delete content
export async function DELETE(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  return withApi(request, async req => {
    try {
      const contentId = params.id;

      // Check if content exists and user owns it
      const content = await prisma.content.findUnique({
        where: { id: contentId },
        select: {
          id: true,
          artistId: true,
          fileUrl: true,
          thumbnailUrl: true,
        },
      });

      if (!content) {
        return NextResponse.json({ error: 'Content not found' }, { status: 404 });
      }

      if (content.artistId !== req.user.id) {
        return NextResponse.json(
          { error: 'You can only delete your own content' },
          { status: 403 }
        );
      }

      // Delete the row first, unless a release order or a sold drop holds the media
      // (409, file kept).
      const removed = await deleteUnlockedContent(contentId, { keepSold: true });
      if (removed !== 'deleted') {
        return NextResponse.json(
          {
            error:
              removed === 'locked'
                ? 'This media is part of a release order and cannot be changed or deleted'
                : 'Fans have bought a drop with this in it, so it has to stay available to them',
          },
          { status: 409 }
        );
      }

      // Delete the stored files (only those in the owner's own prefix)
      try {
        if (content.fileUrl) {
          await FileUploader.deleteFromStorage(content.fileUrl, content.artistId);
        }

        if (content.thumbnailUrl) {
          await FileUploader.deleteFromStorage(content.thumbnailUrl, content.artistId);
        }
      } catch (storageError) {
        // Log error but don't fail the request - database deletion succeeded
        logger.error('Failed to delete files from storage', {
          contentId,
          error: storageError,
        });
      }

      logger.info('Content deleted', {
        contentId,
        userId: req.user.id,
      });

      return NextResponse.json({
        success: true,
        message: 'Content deleted successfully',
      });
    } catch (error) {
      logger.error(
        'Content deletion error',
        { userId: req.user?.id, contentId: params.id },
        error as Error
      );
      return NextResponse.json({ error: 'Failed to delete content' }, { status: 500 });
    }
  });
}
