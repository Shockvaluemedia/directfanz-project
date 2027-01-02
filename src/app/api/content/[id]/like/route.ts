import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { checkContentAccess } from '@/lib/content-access';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';

interface Props {
  params: Promise<{ id: string }>;
}

/**
 * Sets whether the user likes an item. Repeating a request changes nothing, so
 * a double click or a retry can't move the count twice.
 */
async function setLike(request: NextRequest, props: Props, liked: boolean) {
  const { id: contentId } = await props.params;
  return withApi(request, async req => {
    try {
      if (liked) {
        const access = await checkContentAccess(req.user.id, contentId);
        if (!access.hasAccess) {
          return access.reason === 'not_found'
            ? NextResponse.json({ error: 'Content not found' }, { status: 404 })
            : NextResponse.json({ error: 'Access denied' }, { status: 403 });
        }
      }

      const totalLikes = await prisma.$transaction(async tx => {
        const { count } = liked
          ? await tx.content_likes.createMany({
              data: [{ id: crypto.randomUUID(), userId: req.user.id, contentId }],
              skipDuplicates: true,
            })
          : await tx.content_likes.deleteMany({ where: { userId: req.user.id, contentId } });
        const content =
          count > 0
            ? await tx.content.update({
                where: { id: contentId },
                data: { totalLikes: { increment: liked ? 1 : -1 } },
                select: { totalLikes: true },
              })
            : await tx.content.findUnique({
                where: { id: contentId },
                select: { totalLikes: true },
              });
        return content?.totalLikes ?? 0;
      });

      return NextResponse.json({ liked, totalLikes });
    } catch (error) {
      logger.error('Could not save like', { contentId, liked }, error as Error);
      return NextResponse.json({ error: 'Failed to save your like' }, { status: 500 });
    }
  });
}

export async function POST(request: NextRequest, props: Props) {
  return setLike(request, props, true);
}

export async function DELETE(request: NextRequest, props: Props) {
  return setLike(request, props, false);
}
