import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { createReply, createReplySchema } from '@/lib/fan-board';
import { boardErrorResponse } from '../../../errors';

// POST /api/board/threads/:id/replies { body }
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withApi(request, async req => {
    try {
      const input = createReplySchema.parse(await request.json());
      const reply = await createReply(req.user, id, input);
      return NextResponse.json({ success: true, data: reply }, { status: 201 });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to post the reply');
    }
  });
}
