import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withArtistApi } from '@/lib/api-auth';
import { checkInTicket, EventError } from '@/lib/events';

const checkInSchema = z.object({ code: z.string().trim().min(1).max(100) }).strict();

// POST /api/artist/events/:id/checkin { code } - scan a ticket at the door.
// The code is the ticket id shown to the fan. Each ticket checks in once.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withArtistApi(request, async req => {
    try {
      const { code } = checkInSchema.parse(await request.json());
      const result = await checkInTicket(req.user.id, id, code);
      return NextResponse.json({
        success: true,
        data: { ...result, checkedInAt: result.checkedInAt.toISOString() },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json({ success: false, error: 'A ticket code is required' }, { status: 400 });
      }
      if (error instanceof EventError) {
        return NextResponse.json({ success: false, error: error.message }, { status: error.status });
      }
      console.error('Error checking in ticket:', error);
      return NextResponse.json({ success: false, error: 'Check-in failed' }, { status: 500 });
    }
  });
}
