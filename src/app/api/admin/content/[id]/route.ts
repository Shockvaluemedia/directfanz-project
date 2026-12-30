import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAdminApi } from '@/lib/api-auth';
import { logger } from '@/lib/logger';
import { formatAdminContentItem, isAdminInDatabase, reviewContent } from '@/lib/admin-moderation';

const reviewSchema = z.object({
  status: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().max(1000).optional(),
});

// PATCH /api/admin/content/[id] - approve or reject an item from the moderation queue
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  return withAdminApi(request, async req => {
    try {
      if (!(await isAdminInDatabase(req.user.id))) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
      }

      const body = await request.json().catch(() => null);
      const parsed = reviewSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: 'Invalid input', details: parsed.error.issues },
          { status: 400 }
        );
      }

      const updated = await reviewContent({
        contentId: id,
        adminId: req.user.id,
        decision: parsed.data.status,
        reason: parsed.data.reason,
      });
      if (!updated) {
        return NextResponse.json({ error: 'Content not found' }, { status: 404 });
      }

      return NextResponse.json({ success: true, content: formatAdminContentItem(updated) });
    } catch (error) {
      logger.error(
        'Admin content review error',
        { adminUserId: req.user?.id, contentId: id },
        error as Error
      );
      return NextResponse.json({ error: 'Failed to update content' }, { status: 500 });
    }
  });
}
