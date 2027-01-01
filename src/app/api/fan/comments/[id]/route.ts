import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withApi } from '@/lib/api-auth';
import { checkContentAccess } from '@/lib/content-access';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { updateCommentSchema } from '@/lib/validations';

const include = {
  users: { select: { id: true, displayName: true, avatar: true } },
} as const;

interface Props {
  params: Promise<{ id: string }>;
}

const notFound = () => NextResponse.json({ error: 'Comment not found' }, { status: 404 });

// GET /api/fan/comments/[id]
export async function GET(request: NextRequest, props: Props) {
  const { id } = await props.params;
  return withApi(request, async req => {
    try {
      const comment = await prisma.comments.findUnique({ where: { id }, include });
      if (!comment) return notFound();
      const access = await checkContentAccess(req.user.id, comment.contentId);
      return access.hasAccess ? NextResponse.json({ comment }) : notFound();
    } catch (error) {
      logger.error('Error fetching comment', { commentId: id }, error as Error);
      return NextResponse.json({ error: 'Failed to fetch comment' }, { status: 500 });
    }
  });
}

// PUT /api/fan/comments/[id] - only the person who wrote it can change the words
export async function PUT(request: NextRequest, props: Props) {
  const { id } = await props.params;
  return withApi(request, async req => {
    try {
      const existing = await prisma.comments.findUnique({
        where: { id },
        select: { fanId: true },
      });
      if (!existing) return notFound();
      if (existing.fanId !== req.user.id) {
        return NextResponse.json({ error: 'You can only edit your own comments' }, { status: 403 });
      }

      const { text } = updateCommentSchema.parse(await request.json());
      const comment = await prisma.comments.update({
        where: { id },
        data: { text, updatedAt: new Date() },
        include,
      });
      return NextResponse.json({ comment });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: error.issues[0]?.message ?? 'Invalid comment' },
          { status: 400 }
        );
      }
      logger.error('Error updating comment', { commentId: id }, error as Error);
      return NextResponse.json({ error: 'Failed to update comment' }, { status: 500 });
    }
  });
}

// DELETE /api/fan/comments/[id] - its author, the artist whose content it is on, or an admin
export async function DELETE(request: NextRequest, props: Props) {
  const { id } = await props.params;
  return withApi(request, async req => {
    try {
      const existing = await prisma.comments.findUnique({
        where: { id },
        select: { fanId: true, content: { select: { artistId: true } } },
      });
      if (!existing) return notFound();
      const allowed =
        req.user.role === 'ADMIN' ||
        [existing.fanId, existing.content.artistId].includes(req.user.id);
      if (!allowed) {
        return NextResponse.json({ error: 'You cannot remove this comment' }, { status: 403 });
      }

      await prisma.comments.delete({ where: { id } });
      return NextResponse.json({ success: true });
    } catch (error) {
      logger.error('Error deleting comment', { commentId: id }, error as Error);
      return NextResponse.json({ error: 'Failed to delete comment' }, { status: 500 });
    }
  });
}
