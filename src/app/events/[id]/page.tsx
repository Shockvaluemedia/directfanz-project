import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { EVENT_STATUS, EVENT_TICKET, toPublicEvent } from '@/lib/events';
import { EventView } from '@/components/stage/event-view';
import { getViewer, viewerIsMember } from '@/components/stage/server';

export const dynamic = 'force-dynamic';

interface EventPageProps {
  params: Promise<{ id: string }>;
}

async function loadEvent(id: string) {
  const event = await prisma.events.findUnique({ where: { id } });
  if (!event || event.status === EVENT_STATUS.DRAFT) return null;
  const artist = await prisma.users.findUnique({
    where: { id: event.artistId },
    select: { displayName: true, avatar: true },
  });
  return { event, artist };
}

export async function generateMetadata({ params }: EventPageProps): Promise<Metadata> {
  const loaded = await loadEvent((await params).id);
  if (!loaded) return { title: 'Show not found | DirectFanz' };
  const name = loaded.artist?.displayName ?? 'DirectFanz';
  return {
    title: `${loaded.event.title}: ${name} live in ${loaded.event.city} | DirectFanz`,
    description: loaded.event.description ?? `${name} live at ${loaded.event.venueName}.`,
  };
}

// An in-person show. Parked with the "events" feature (middleware answers 404
// until it is switched on). Tickets go through the purchase checkout route.
export default async function EventPage({ params }: EventPageProps) {
  const loaded = await loadEvent((await params).id);
  if (!loaded) notFound();
  const { event, artist } = loaded;

  const viewer = await getViewer();
  const [tickets, isMember] = await Promise.all([
    viewer.userId
      ? prisma.purchases.findMany({
          where: { fanId: viewer.userId, itemType: EVENT_TICKET, itemId: event.id, status: 'PAID' },
          select: { id: true },
          orderBy: { paidAt: 'asc' },
        })
      : Promise.resolve([]),
    viewerIsMember(viewer.userId, event.artistId),
  ]);

  return (
    <EventView
      event={toPublicEvent(event)}
      artistName={artist?.displayName ?? ''}
      artistAvatar={artist?.avatar ?? null}
      viewer={{ signedIn: viewer.signedIn, isFan: viewer.isFan, isMember }}
      ticketCodes={tickets.map(ticket => ticket.id)}
    />
  );
}
