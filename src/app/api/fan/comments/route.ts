import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { withApi } from '@/lib/api-auth';
import { checkContentAccess } from '@/lib/content-access';
import { createComment, getCommentsByContentId } from '@/lib/database';
import { createCommentSchema, idSchema } from '@/lib/validations';
import { logger } from '@/lib/logger';
import { notifyContentComment } from '@/lib/notifications';

/** Comments belong to the content, so only people who can open it see or add them. */
async function denied(userId: string, contentId: string): Promise<NextResponse | null> {
  const access = await checkContentAccess(userId, contentId);
  if (access.hasAccess) return null;
  return access.reason === 'not_found'
    ? NextResponse.json({ error: 'Content not found' }, { status: 404 })
    : NextResponse.json({ error: 'Join this membership to see comments' }, { status: 403 });
}

// GET /api/fan/comments?contentId=xxx
export async function GET(request: NextRequest) {
  return withApi(request, async req => {
    const contentId = idSchema.safeParse(new URL(request.url).searchParams.get('contentId'));
    if (!contentId.success) {
      return NextResponse.json({ error: 'Content ID is required' }, { status: 400 });
    }
    try {
      return (
        (await denied(req.user.id, contentId.data)) ??
        NextResponse.json({ comments: await getCommentsByContentId(contentId.data) })
      );
    } catch (error) {
      logger.error('Error fetching comments', { userId: req.user.id }, error as Error);
      return NextResponse.json({ error: 'Failed to fetch comments' }, { status: 500 });
    }
  });
}

// POST /api/fan/comments
export async function POST(request: NextRequest) {
  return withApi(request, async req => {
    try {
      const { contentId, text } = createCommentSchema.parse(await request.json());

      const refusal = await denied(req.user.id, contentId);
      if (refusal) return refusal;

      const comment = await createComment({ contentId, fanId: req.user.id, text });

      // The comment is saved; a failed email must not report it as lost.
      await notifyContentComment(contentId, text, req.user.id, req.user.name || 'A fan').catch(
        error => logger.error('Comment email failed', { contentId }, error as Error)
      );

      return NextResponse.json({ comment }, { status: 201 });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { error: error.issues[0]?.message ?? 'Invalid comment' },
          { status: 400 }
        );
      }
      logger.error('Error creating comment', { userId: req.user.id }, error as Error);
      return NextResponse.json({ error: 'Failed to create comment' }, { status: 500 });
    }
  });
}
