import { NextRequest, NextResponse } from 'next/server';
import { isAdminInDatabase } from '@/lib/admin-moderation';
import { withAdminApi } from '@/lib/api-auth';
import { changeSeeAccess, SeeAccessError, seeAccessSchema } from '@/lib/see/access';

const failure = (error: string, status: number) =>
  NextResponse.json({ success: false, error }, { status });

// POST /api/admin/rights { action, ... } - change an artist link or a buyer's country check
export async function POST(request: NextRequest) {
  return withAdminApi(request, async req => {
    // The session role can be stale, and this decides who can sell and buy.
    if (!(await isAdminInDatabase(req.user.id))) return failure('Admins only', 403);
    const input = seeAccessSchema.safeParse(await request.json().catch(() => null));
    if (!input.success) return failure(input.error.issues[0]?.message ?? 'Invalid request', 400);
    try {
      await changeSeeAccess(input.data, req.user.id);
      return NextResponse.json({ success: true, data: null });
    } catch (error) {
      if (error instanceof SeeAccessError) return failure(error.message, error.status);
      console.error('Rights access change failed:', error);
      return failure("That didn't go through. Try again.", 500);
    }
  });
}
