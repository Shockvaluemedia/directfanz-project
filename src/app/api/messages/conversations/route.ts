import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { LIST_PAGE_SIZE, listContacts, listConversations } from '@/lib/messages';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// GET /api/messages/conversations?limit=100 - everyone the user has exchanged
// messages with, and the people they can start a conversation with
export async function GET(request: NextRequest) {
  return withApi(request, async req => {
    try {
      const asked = Number(new URL(request.url).searchParams.get('limit'));
      const limit = Number.isInteger(asked) && asked > 0 ? asked : LIST_PAGE_SIZE;
      const [conversations, contacts] = await Promise.all([
        listConversations(req.user.id, limit),
        listContacts(req.user, limit),
      ]);
      return NextResponse.json({ success: true, data: { conversations, contacts } });
    } catch (error) {
      logger.error('Get conversations error', { userId: req.user?.id }, error as Error);
      return NextResponse.json({ error: 'Failed to fetch conversations' }, { status: 500 });
    }
  });
}
