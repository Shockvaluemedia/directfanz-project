import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { removeReply } from '@/lib/fan-board';
import { boardErrorResponse } from '../../errors';

// DELETE /api/board/replies/:id - its author, the board's artist, or an admin
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withApi(request, async req => {
    try {
      const data = await removeReply(req.user, id);
      return NextResponse.json({ success: true, data });
    } catch (error) {
      return boardErrorResponse(error, 'Failed to remove the reply');
    }
  });
}
