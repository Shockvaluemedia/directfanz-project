import { prisma } from '@/lib/prisma';
import { eventsEnabled } from '@/lib/events';
import { PURCHASE_STATUS } from '@/lib/purchases';
import { isTicketed } from '@/lib/stream-access';

/** Everything a fan has paid for, read from their purchases and memberships. */

export interface LibraryItem {
  id: string;
  title: string;
  type: string;
}

export interface LibraryDrop {
  purchaseId: string;
  dropId: string;
  title: string;
  artistName: string;
  /** Who sold it: the artist, or the company that did. Kept from the order itself. */
  soldBy: string;
  artwork: string | null;
  boughtAt: string;
  items: LibraryItem[];
}

export interface LibraryTicket {
  purchaseId: string;
  kind: 'party' | 'event';
  title: string;
  artistName: string;
  soldBy: string;
  startsAt: string | null;
  /** The venue's time zone for an in-person event; a party uses the fan's own. */
  timeZone: string | null;
  live: boolean;
  href: string;
  /** Where an in-person event is held. */
  place: string | null;
}

export interface LibraryMembership {
  id: string;
  artistId: string;
  artistName: string;
  avatar: string | null;
  tierName: string;
  paidUntil: string;
}

export interface FanLibrary {
  memberships: LibraryMembership[];
  drops: LibraryDrop[];
  /** Tickets still worth holding: anything not over yet, soonest first. */
  tickets: LibraryTicket[];
}

/** How long an event with no end time stays on the list after it starts. */
const EVENT_GRACE_MS = 12 * 60 * 60 * 1000;

const ids = (purchases: { itemType: string; itemId: string }[], itemType: string) =>
  purchases.filter(purchase => purchase.itemType === itemType).map(purchase => purchase.itemId);

export async function getFanLibrary(fanId: string, now = new Date()): Promise<FanLibrary> {
  const [purchases, subscriptions] = await Promise.all([
    prisma.purchases.findMany({
      where: { fanId, status: PURCHASE_STATUS.PAID },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        itemType: true,
        itemId: true,
        artistId: true,
        createdAt: true,
        sellerCompany: { select: { name: true } },
      },
    }),
    prisma.subscriptions.findMany({
      where: { fanId, status: 'ACTIVE', currentPeriodEnd: { gte: now } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        artistId: true,
        currentPeriodEnd: true,
        tiers: { select: { name: true } },
      },
    }),
  ]);

  const [drops, parties, events] = await Promise.all([
    prisma.drops.findMany({
      where: { id: { in: ids(purchases, 'DROP') } },
      select: {
        id: true,
        title: true,
        drop_content: {
          // Something an admin took down no longer opens, so it is not listed.
          where: { content: { status: { not: 'REJECTED' } } },
          orderBy: { createdAt: 'asc' },
          select: {
            content: { select: { id: true, title: true, type: true, thumbnailUrl: true } },
          },
        },
      },
    }),
    prisma.live_streams.findMany({
      where: {
        id: { in: ids(purchases, 'LIVE_STREAM_TICKET') },
        status: { in: ['SCHEDULED', 'LIVE'] },
      },
      select: {
        id: true,
        title: true,
        status: true,
        scheduledAt: true,
        requiresPayment: true,
        paymentAmount: true,
      },
    }),
    eventsEnabled()
      ? prisma.events.findMany({
          where: {
            id: { in: ids(purchases, 'EVENT_TICKET') },
            status: { not: 'CANCELED' },
            OR: [
              { endsAt: { gte: now } },
              { endsAt: null, startsAt: { gte: new Date(now.getTime() - EVENT_GRACE_MS) } },
            ],
          },
          select: {
            id: true,
            title: true,
            startsAt: true,
            venueName: true,
            city: true,
            timezone: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const artistIds = [...new Set([...purchases, ...subscriptions].map(row => row.artistId))];
  const artists = new Map(
    (
      await prisma.users.findMany({
        where: { id: { in: artistIds } },
        select: { id: true, displayName: true, avatar: true },
      })
    ).map(artist => [artist.id, artist])
  );
  const dropById = new Map(drops.map(drop => [drop.id, drop]));
  const partyById = new Map(parties.map(party => [party.id, party]));
  const eventById = new Map(events.map(event => [event.id, event]));

  const library: FanLibrary = {
    memberships: subscriptions.map(subscription => ({
      id: subscription.id,
      artistId: subscription.artistId,
      artistName: artists.get(subscription.artistId)?.displayName ?? '',
      avatar: artists.get(subscription.artistId)?.avatar ?? null,
      tierName: subscription.tiers.name,
      paidUntil: subscription.currentPeriodEnd.toISOString(),
    })),
    drops: [],
    tickets: [],
  };

  for (const purchase of purchases) {
    const artist = artists.get(purchase.artistId);
    const artistName = artist?.displayName ?? '';
    const soldBy = purchase.sellerCompany?.name ?? artistName;

    const drop = purchase.itemType === 'DROP' ? dropById.get(purchase.itemId) : undefined;
    if (drop) {
      const content = drop.drop_content.map(row => row.content);
      library.drops.push({
        purchaseId: purchase.id,
        dropId: drop.id,
        title: drop.title,
        artistName,
        soldBy,
        artwork: content.find(item => item.thumbnailUrl)?.thumbnailUrl ?? artist?.avatar ?? null,
        boughtAt: purchase.createdAt.toISOString(),
        items: content.map(({ id, title, type }) => ({ id, title, type })),
      });
    }

    const party =
      purchase.itemType === 'LIVE_STREAM_TICKET' ? partyById.get(purchase.itemId) : undefined;
    if (party) {
      library.tickets.push({
        purchaseId: purchase.id,
        kind: 'party',
        title: party.title,
        artistName,
        soldBy,
        startsAt: party.scheduledAt?.toISOString() ?? null,
        timeZone: null,
        live: party.status === 'LIVE',
        // A party made free since has no ticket page, only its room.
        href: isTicketed(party) ? `/parties/${party.id}` : `/stream/${party.id}`,
        place: null,
      });
    }

    const event = purchase.itemType === 'EVENT_TICKET' ? eventById.get(purchase.itemId) : undefined;
    if (event) {
      library.tickets.push({
        purchaseId: purchase.id,
        kind: 'event',
        title: event.title,
        artistName,
        soldBy,
        startsAt: event.startsAt.toISOString(),
        timeZone: event.timezone,
        live: false,
        href: `/events/${event.id}`,
        place: `${event.venueName}, ${event.city}`,
      });
    }
  }

  library.tickets.sort((a, b) => {
    if (a.live !== b.live) return a.live ? -1 : 1;
    if (!a.startsAt || !b.startsAt) return a.startsAt ? -1 : b.startsAt ? 1 : 0;
    return a.startsAt.localeCompare(b.startsAt);
  });
  return library;
}

/** The items a fan can open from a drop they own. */
export async function getDropItems(dropId: string): Promise<LibraryItem[]> {
  const rows = await prisma.drop_content.findMany({
    where: { dropId, content: { status: { not: 'REJECTED' } } },
    orderBy: { createdAt: 'asc' },
    select: { content: { select: { id: true, title: true, type: true } } },
  });
  return rows.map(row => row.content);
}

/**
 * What to say when a fan comes back from checkout. Stripe confirms the payment
 * to us separately, so the purchase can still be on its way.
 */
export async function getCheckoutResult(fanId: string, checkoutSessionId: string) {
  const purchase = await prisma.purchases.findFirst({
    where: { fanId, stripeCheckoutSessionId: checkoutSessionId },
    select: { title: true, status: true },
  });
  if (!purchase) return null;
  switch (purchase.status) {
    case PURCHASE_STATUS.PAID:
      return { ready: true, text: `${purchase.title} is yours. Thank you for the support.` };
    case PURCHASE_STATUS.PENDING:
      return {
        ready: false,
        text: `We are confirming your payment for ${purchase.title}. It shows up here in a moment, so refresh this page shortly.`,
      };
    case PURCHASE_STATUS.REVIEW:
      return {
        ready: false,
        text: `Your payment for ${purchase.title} is being checked. You will get it, or a full refund, within two business days.`,
      };
    default:
      return { ready: false, text: `Your payment for ${purchase.title} did not go through.` };
  }
}
