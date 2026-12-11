import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { EVENT_STATUS, EVENT_TICKET, toPublicEvent } from '@/lib/events';

// GET /api/events/:id - what a fan sees before buying, plus the codes of the
// tickets they hold. Drafts are hidden. Parked with the "events" feature.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const event = await prisma.events.findUnique({ where: { id } });
    if (!event || event.status === EVENT_STATUS.DRAFT) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 });
    }

    const session = await getServerSession(authOptions);
    // Every paid ticket the fan holds: two checkouts opened before either was
    // paid can both complete, and each paid ticket checks in once.
    const tickets = session?.user?.id
      ? await prisma.purchases.findMany({
          where: { fanId: session.user.id, itemType: EVENT_TICKET, itemId: id, status: 'PAID' },
          select: { id: true },
          orderBy: { paidAt: 'asc' },
        })
      : [];
    const myTicketCodes = tickets.map(ticket => ticket.id);

    return NextResponse.json({
      data: {
        ...toPublicEvent(event),
        myTicketCodes,
        myTicketCode: myTicketCodes[0] ?? null,
      },
    });
  } catch (error) {
    console.error('Error fetching event:', error);
    return NextResponse.json({ error: 'Failed to fetch event' }, { status: 500 });
  }
}
