import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { listConversations } from '@/lib/messages';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// GET /api/messages/conversations - everyone the user has exchanged messages with
export async function GET(request: NextRequest) {
  return withApi(request, async req => {
    try {
      return NextResponse.json({
        success: true,
        data: { conversations: await listConversations(req.user.id) },
      });
    } catch (error) {
      logger.error('Get conversations error', { userId: req.user?.id }, error as Error);
      return NextResponse.json({ error: 'Failed to fetch conversations' }, { status: 500 });
    }
  });
}
