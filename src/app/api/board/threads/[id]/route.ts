import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { getThread, moderateThread, moderateThreadSchema } from '@/lib/fan-board';
import { boardErrorResponse } from '../../errors';

type Params = { params: Promise<{ id: string }> };

// GET /api/board/threads/:id?cursor= - a thread and a page of its replies
export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withApi(request, async req => {
    try {
      const cursor = request.nextUrl.searchParams.get('cursor') ?? undefined;
      const data = await getThread(req.user, id, cursor);
      return NextResponse.json({ success: true, data });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to load the thread');
    }
  });
}

// PATCH /api/board/threads/:id { pinned?, locked?, remove? }
export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withApi(request, async req => {
    try {
      const input = moderateThreadSchema.parse(await request.json());
      const data = await moderateThread(req.user, id, input);
      return NextResponse.json({ success: true, data });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to update the thread');
    }
  });
}
