import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withArtistApi } from '@/lib/api-auth';
import { prisma } from '@/lib/prisma';
import { createEvent, createEventSchema, EventError, toPublicEvent } from '@/lib/events';

// In-person events. Parked behind the "events" feature switch (middleware
// answers 404 until NEXT_PUBLIC_UNPARK_FEATURES includes "events").

function artistView(event: NonNullable<Awaited<ReturnType<typeof prisma.events.findUnique>>>) {
  return {
    ...toPublicEvent(event),
    capacity: event.capacity,
    soldCount: event.soldCount,
    reservedCount: event.reservedCount,
  };
}

// GET /api/artist/events - the signed-in artist's events, soonest first
export async function GET(request: NextRequest) {
  return withArtistApi(request, async req => {
    try {
      const events = await prisma.events.findMany({
        where: { artistId: req.user.id },
        orderBy: { startsAt: 'asc' },
      });
      return NextResponse.json({ success: true, data: events.map(artistView) });
    } catch (error) {
      console.error('Error fetching artist events:', error);
      return NextResponse.json({ success: false, error: 'Failed to fetch events' }, { status: 500 });
    }
  });
}

// POST /api/artist/events - create an event (always starts as DRAFT)
export async function POST(request: NextRequest) {
  return withArtistApi(request, async req => {
    try {
      const input = createEventSchema.parse(await request.json());
      const event = await createEvent(req.user.id, input);
      return NextResponse.json({ success: true, data: artistView(event) }, { status: 201 });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          { success: false, error: 'Validation failed', details: error.errors },
          { status: 400 }
        );
      }
      if (error instanceof EventError) {
        return NextResponse.json({ success: false, error: error.message }, { status: error.status });
      }
      console.error('Error creating event:', error);
      return NextResponse.json({ success: false, error: 'Failed to create event' }, { status: 500 });
    }
  });
}
