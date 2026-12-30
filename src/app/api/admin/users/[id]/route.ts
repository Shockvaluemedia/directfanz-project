import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAdminApi } from '@/lib/api-auth';
import { logger } from '@/lib/logger';
import { isAdminInDatabase, ModerationError, setUserBanned } from '@/lib/admin-moderation';

const banSchema = z.object({
  isBanned: z.boolean(),
});

function formatUser(user: { id: string; email: string; displayName: string; role: string; status: string }) {
  return {
    id: user.id,
    email: user.email,
    name: user.displayName,
    role: user.role,
    status: user.status,
    isBanned: user.status === 'BANNED',
  };
}

// PATCH /api/admin/users/[id] - ban or unban an account
export async function PATCH(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  return withAdminApi(request, async req => {
    try {
      if (!(await isAdminInDatabase(req.user.id))) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
      }

      const body = await request.json().catch(() => null);
      const parsed = banSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: 'Invalid input', details: parsed.error.issues },
          { status: 400 }
        );
      }

      const updated = await setUserBanned({
        userId: id,
        adminId: req.user.id,
        isBanned: parsed.data.isBanned,
      });
      return NextResponse.json({ success: true, user: formatUser(updated) });
    } catch (error) {
      if (error instanceof ModerationError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      logger.error(
        'Admin user ban/unban error',
        { adminUserId: req.user?.id, targetUserId: id },
        error as Error
      );
      return NextResponse.json({ error: 'Failed to update user' }, { status: 500 });
    }
  });
}
