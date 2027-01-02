import { after, NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withArtistApi } from '@/lib/api-auth';
import { refundCanceledTickets } from '@/lib/canceled-tickets';
import { prisma } from '@/lib/prisma';
import {
  EVENT_STATUS,
  EventError,
  listAttendees,
  toPublicEvent,
  updateEvent,
  updateEventSchema,
} from '@/lib/events';

type Params = { params: Promise<{ id: string }> };

function errorResponse(error: unknown, action: string) {
  if (error instanceof z.ZodError) {
    return NextResponse.json(
      { success: false, error: 'Validation failed', details: error.issues },
      { status: 400 }
    );
  }
  if (error instanceof EventError) {
    return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  }
  console.error(`Error ${action} event:`, error);
  return NextResponse.json({ success: false, error: `Failed to ${action} event` }, { status: 500 });
}

// GET /api/artist/events/:id - one of the artist's events with its door list
export async function GET(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withArtistApi(request, async req => {
    try {
      const event = await prisma.events.findUnique({ where: { id } });
      if (!event || event.artistId !== req.user.id) {
        return NextResponse.json({ success: false, error: 'Event not found' }, { status: 404 });
      }
      const attendees = await listAttendees(req.user.id, id);
      return NextResponse.json({
        success: true,
        data: {
          ...toPublicEvent(event),
          capacity: event.capacity,
          soldCount: event.soldCount,
          reservedCount: event.reservedCount,
          attendees,
        },
      });
    } catch (error) {
      return errorResponse(error, 'load');
    }
  });
}

// PATCH /api/artist/events/:id - edit, publish or cancel. The price is locked
// once tickets are out and capacity can't drop below them. Canceling
// refunds every paid ticket; Stripe confirms each with a charge.refunded webhook.
export async function PATCH(request: NextRequest, { params }: Params) {
  const { id } = await params;
  return withArtistApi(request, async req => {
    try {
      const input = updateEventSchema.parse(await request.json());
      const event = await updateEvent(req.user.id, id, input);
      if (event.status === EVENT_STATUS.CANCELED) after(() => refundCanceledTickets(event.id));
      return NextResponse.json({
        success: true,
        data: {
          ...toPublicEvent(event),
          capacity: event.capacity,
          soldCount: event.soldCount,
          reservedCount: event.reservedCount,
        },
      });
    } catch (error) {
      return errorResponse(error, 'update');
    }
  });
}
