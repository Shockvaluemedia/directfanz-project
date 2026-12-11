import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { createThread, createThreadSchema, listThreads } from '@/lib/fan-board';
import { boardErrorResponse } from '../../../errors';

// An artist's fan board. Members and the artist only. Parked behind the
// "discussions" feature switch (middleware answers 404 until it is on).

type Params = { params: Promise<{ artistId: string }> };

// GET /api/board/artists/:artistId/threads?cursor=
export async function GET(request: NextRequest, { params }: Params) {
  const { artistId } = await params;
  return withApi(request, async req => {
    try {
      const cursor = request.nextUrl.searchParams.get('cursor') ?? undefined;
      const data = await listThreads(req.user, artistId, cursor);
      return NextResponse.json({ success: true, data });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to load the board');
    }
  });
}

// POST /api/board/artists/:artistId/threads { title, body }
export async function POST(request: NextRequest, { params }: Params) {
  const { artistId } = await params;
  return withApi(request, async req => {
    try {
      const input = createThreadSchema.parse(await request.json());
      const thread = await createThread(req.user, artistId, input);
      return NextResponse.json({ success: true, data: thread }, { status: 201 });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to post the thread');
    }
  });
}
