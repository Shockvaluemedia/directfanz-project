import crypto from 'crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { isFeatureParked } from '@/lib/parked-features';

/**
 * In-person events: a show with a venue, a date and paid tickets.
 *
 * A ticket is a one-time purchase (itemType EVENT_TICKET, itemId = event id)
 * paid on the artist's Stripe Connect account through the shared purchase flow
 * in src/lib/purchases.ts. Capacity works like a capped drop: a checkout holds
 * a ticket (reservedCount) until it is paid, fails or expires.
 *
 * The ticket code shown at the door is the purchase id (a random UUID). The
 * artist checks it in once; event_checkins.purchaseId is unique, so a ticket
 * can't be used twice.
 *
 * The whole feature is parked (src/lib/parked-features.ts, "events") until it
 * launches: its routes answer 404 and tickets can't be bought.
 */

export const EVENT_STATUS = {
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  CANCELED: 'CANCELED',
} as const;

export const EVENT_TICKET = 'EVENT_TICKET' as const;

export const MIN_TICKET_PRICE_CENTS = 50;
export const MAX_TICKET_PRICE_CENTS = 100_000;
export const MAX_CAPACITY = 100_000;

export class EventError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'EventError';
  }
}

export function eventsEnabled(): boolean {
  return !isFeatureParked('events');
}

const isoDate = z
  .string()
  .datetime({ offset: true })
  .transform(value => new Date(value));

const timezone = z
  .string()
  .min(1)
  .max(64)
  .refine(tz => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone');

const eventFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(5000).nullish(),
  venueName: z.string().trim().min(1).max(200),
  address: z.string().trim().max(300).nullish(),
  city: z.string().trim().min(1).max(120),
  startsAt: isoDate,
  endsAt: isoDate.nullish(),
  timezone: timezone.optional(),
  /** Ticket price in dollars, whole cents only. */
  ticketPrice: z
    .number()
    .min(MIN_TICKET_PRICE_CENTS / 100)
    .max(MAX_TICKET_PRICE_CENTS / 100)
    .refine(dollars => Math.abs(dollars * 100 - Math.round(dollars * 100)) < 1e-6, {
      message: 'Ticket price must be in whole cents',
    })
    // Store exactly two decimals so JavaScript and PostgreSQL agree on the cents.
    .transform(dollars => Math.round(dollars * 100) / 100),
  salesStartAt: isoDate.nullish(),
  presaleStartsAt: isoDate.nullish(),
  capacity: z.number().int().min(1).max(MAX_CAPACITY).nullish(),
};

export const createEventSchema = z.object(eventFields).strict();
export const updateEventSchema = z
  .object({
    ...eventFields,
    status: z.enum([EVENT_STATUS.DRAFT, EVENT_STATUS.PUBLISHED, EVENT_STATUS.CANCELED]),
  })
  .partial()
  .strict();

export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventInput = z.infer<typeof updateEventSchema>;

interface EventDates {
  startsAt: Date;
  endsAt?: Date | null;
  salesStartAt?: Date | null;
  presaleStartsAt?: Date | null;
}

function checkDates(d: EventDates) {
  if (d.endsAt && d.endsAt <= d.startsAt) {
    throw new EventError('The event must end after it starts', 400);
  }
  if (d.salesStartAt && d.salesStartAt >= d.startsAt) {
    throw new EventError('Ticket sales must open before the event starts', 400);
  }
  if (d.presaleStartsAt) {
    const opens = d.salesStartAt ?? null;
    if (!opens) {
      throw new EventError('A presale needs a date when general sales open', 400);
    }
    if (d.presaleStartsAt >= opens) {
      throw new EventError('The presale must start before general sales open', 400);
    }
  }
}

export async function createEvent(artistId: string, input: CreateEventInput) {
  checkDates(input);
  return prisma.events.create({
    data: {
      id: crypto.randomUUID(),
      artistId,
      title: input.title,
      description: input.description ?? null,
      venueName: input.venueName,
      address: input.address ?? null,
      city: input.city,
      startsAt: input.startsAt,
      endsAt: input.endsAt ?? null,
      ...(input.timezone ? { timezone: input.timezone } : {}),
      ticketPrice: input.ticketPrice,
      salesStartAt: input.salesStartAt ?? null,
      presaleStartsAt: input.presaleStartsAt ?? null,
      capacity: input.capacity ?? null,
      status: EVENT_STATUS.DRAFT,
    },
  });
}

/**
 * Edit an event. The read, the checks against tickets already out and the
 * write run in one transaction holding the event's row lock, so a checkout
 * reserving a ticket (reserveEventTicket's UPDATE takes the same lock) cannot
 * slip in between and leave more tickets out than the new capacity, or a
 * changed price or a draft event with tickets.
 */
export async function updateEvent(artistId: string, eventId: string, input: UpdateEventInput) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "events" WHERE "id" = ${eventId} FOR UPDATE`;
    const event = await tx.events.findUnique({ where: { id: eventId } });
    if (!event || event.artistId !== artistId) {
      throw new EventError('Event not found', 404);
    }
    if (event.status === EVENT_STATUS.CANCELED) {
      throw new EventError('A canceled event cannot be changed', 400);
    }

    const ticketsOut = event.soldCount + event.reservedCount;
    if (ticketsOut > 0) {
      if (
        input.ticketPrice !== undefined &&
        Math.round(input.ticketPrice * 100) !== Math.round(Number(event.ticketPrice) * 100)
      ) {
        throw new EventError('The price cannot change after tickets have sold', 400);
      }
      if (input.status === EVENT_STATUS.DRAFT) {
        throw new EventError('An event with tickets sold cannot go back to draft', 400);
      }
    }
    if (input.capacity !== undefined && input.capacity !== null && input.capacity < ticketsOut) {
      throw new EventError(`Capacity cannot be below the ${ticketsOut} tickets already out`, 400);
    }

    checkDates({
      startsAt: input.startsAt ?? event.startsAt,
      endsAt: input.endsAt !== undefined ? input.endsAt : event.endsAt,
      salesStartAt: input.salesStartAt !== undefined ? input.salesStartAt : event.salesStartAt,
      presaleStartsAt:
        input.presaleStartsAt !== undefined ? input.presaleStartsAt : event.presaleStartsAt,
    });

    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value !== undefined) data[key] = value;
    }
    return tx.events.update({ where: { id: eventId }, data });
  });
}

export type EventAvailability =
  | 'unavailable'
  | 'not_started'
  | 'presale'
  | 'on_sale'
  | 'sold_out'
  | 'ended';

export interface EventForAvailability {
  status: string;
  startsAt: Date;
  salesStartAt: Date | null;
  presaleStartsAt: Date | null;
  capacity: number | null;
  soldCount: number;
  reservedCount: number;
}

/** Whether tickets can be bought now. Sales close when the event starts. */
export function getEventAvailability(
  event: EventForAvailability,
  now: Date = new Date()
): EventAvailability {
  if (event.status !== EVENT_STATUS.PUBLISHED) return 'unavailable';
  if (now >= event.startsAt) return 'ended';
  if (event.capacity !== null && event.soldCount + event.reservedCount >= event.capacity) {
    return 'sold_out';
  }
  if (event.salesStartAt && now < event.salesStartAt) {
    if (event.presaleStartsAt && now >= event.presaleStartsAt) return 'presale';
    return 'not_started';
  }
  return 'on_sale';
}

/**
 * Hold one ticket for a checkout. Done in one conditional UPDATE so two fans
 * can't both take the last ticket. Returns false when none can be held.
 */
export async function reserveEventTicket(
  eventId: string,
  presale = false,
  expectedPriceCents?: number
): Promise<boolean> {
  // When the checkout already resolved a price, hold a ticket only at that
  // price: an edit could change it between the read and this hold (edits may
  // change the price only while no ticket is out, and this hold takes one).
  const price = expectedPriceCents ?? null;
  const updated = await prisma.$executeRaw`
    UPDATE "events"
    SET "reservedCount" = "reservedCount" + 1, "updatedAt" = NOW()
    WHERE "id" = ${eventId}
      AND "status" = 'PUBLISHED'
      AND "startsAt" > NOW()
      AND ("salesStartAt" IS NULL OR "salesStartAt" <= NOW()
        OR (${presale} AND "presaleStartsAt" IS NOT NULL AND "presaleStartsAt" <= NOW()))
      AND ("capacity" IS NULL OR "soldCount" + "reservedCount" < "capacity")
      AND (${price}::integer IS NULL OR ROUND("ticketPrice" * 100) = ${price}::integer)
  `;
  return updated === 1;
}

/**
 * The client the counter updates below run on: the app client, or a
 * transaction so a counter changes together with its purchase's status.
 */
type EventsDb = Pick<Prisma.TransactionClient, 'events' | '$executeRaw'>;

/** Give back a ticket held by a checkout that failed or expired. */
export async function releaseEventTicket(eventId: string, db: EventsDb = prisma): Promise<void> {
  await db.events.updateMany({
    where: { id: eventId, reservedCount: { gt: 0 } },
    data: { reservedCount: { decrement: 1 } },
  });
}

/** Count a paid ticket as sold (the hold, if any, becomes the sale). */
export async function confirmEventTicket(
  eventId: string,
  heldTicket: boolean,
  db: EventsDb = prisma
): Promise<void> {
  if (heldTicket) {
    await db.$executeRaw`
      UPDATE "events"
      SET "soldCount" = "soldCount" + 1,
          "reservedCount" = GREATEST("reservedCount" - 1, 0),
          "updatedAt" = NOW()
      WHERE "id" = ${eventId}
    `;
    return;
  }
  await db.events.update({ where: { id: eventId }, data: { soldCount: { increment: 1 } } });
}

/** A refunded ticket frees its place. */
export async function refundEventTicket(eventId: string, db: EventsDb = prisma): Promise<void> {
  await db.events.updateMany({
    where: { id: eventId, soldCount: { gt: 0 } },
    data: { soldCount: { decrement: 1 } },
  });
}

type EventRow = Awaited<ReturnType<typeof prisma.events.findUnique>>;

/** The fields anyone may see about a published event. */
export function toPublicEvent(event: NonNullable<EventRow>, now: Date = new Date()) {
  const availability = getEventAvailability(event, now);
  return {
    id: event.id,
    artistId: event.artistId,
    title: event.title,
    description: event.description,
    venueName: event.venueName,
    address: event.address,
    city: event.city,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt?.toISOString() ?? null,
    timezone: event.timezone,
    ticketPrice: Number(event.ticketPrice.toString()),
    currency: event.currency,
    salesStartAt: event.salesStartAt?.toISOString() ?? null,
    presaleStartsAt: event.presaleStartsAt?.toISOString() ?? null,
    status: event.status,
    availability,
    ticketsLeft:
      event.capacity === null
        ? null
        : Math.max(0, event.capacity - event.soldCount - event.reservedCount),
  };
}

export type CheckInResult =
  | { status: 'checked_in'; fanName: string | null; checkedInAt: Date }
  | { status: 'already_checked_in'; fanName: string | null; checkedInAt: Date };

/**
 * Check a ticket in at the door. Only the event's artist can do it. The code
 * is the ticket's purchase id. A ticket must be PAID (not refunded) and for
 * this event.
 */
export async function checkInTicket(
  artistId: string,
  eventId: string,
  code: string
): Promise<CheckInResult> {
  const event = await prisma.events.findUnique({ where: { id: eventId } });
  if (!event || event.artistId !== artistId) {
    throw new EventError('Event not found', 404);
  }
  if (event.status !== EVENT_STATUS.PUBLISHED) {
    throw new EventError('This event is not running', 400);
  }

  const purchase = await prisma.purchases.findUnique({
    where: { id: code },
    include: { users: { select: { displayName: true } } },
  });
  if (
    !purchase ||
    purchase.itemType !== EVENT_TICKET ||
    purchase.itemId !== eventId ||
    purchase.artistId !== artistId
  ) {
    throw new EventError('This is not a ticket for this event', 404);
  }
  if (purchase.status !== 'PAID') {
    throw new EventError('This ticket is not valid (unpaid or refunded)', 400);
  }

  const fanName = purchase.users?.displayName ?? null;
  const existing = await prisma.event_checkins.findUnique({ where: { purchaseId: purchase.id } });
  if (existing) {
    return { status: 'already_checked_in', fanName, checkedInAt: existing.checkedInAt };
  }

  try {
    const row = await prisma.event_checkins.create({
      data: {
        id: crypto.randomUUID(),
        eventId,
        purchaseId: purchase.id,
        checkedInBy: artistId,
      },
    });
    return { status: 'checked_in', fanName, checkedInAt: row.checkedInAt };
  } catch (error: unknown) {
    // Two scans at once: the unique purchaseId lets only one through.
    if ((error as { code?: string })?.code === 'P2002') {
      const row = await prisma.event_checkins.findUnique({ where: { purchaseId: purchase.id } });
      if (row) return { status: 'already_checked_in', fanName, checkedInAt: row.checkedInAt };
    }
    throw error;
  }
}

/** Ticket holders for the artist's door list. */
export async function listAttendees(artistId: string, eventId: string) {
  const event = await prisma.events.findUnique({ where: { id: eventId } });
  if (!event || event.artistId !== artistId) {
    throw new EventError('Event not found', 404);
  }
  const [tickets, checkins] = await Promise.all([
    prisma.purchases.findMany({
      where: { itemType: EVENT_TICKET, itemId: eventId, status: 'PAID' },
      select: { id: true, paidAt: true, users: { select: { displayName: true } } },
      orderBy: { paidAt: 'asc' },
    }),
    prisma.event_checkins.findMany({
      where: { eventId },
      select: { purchaseId: true, checkedInAt: true },
    }),
  ]);
  const checkedIn = new Map(checkins.map(c => [c.purchaseId, c.checkedInAt]));
  return tickets.map(t => ({
    ticketId: t.id,
    fanName: t.users?.displayName ?? null,
    paidAt: t.paidAt?.toISOString() ?? null,
    checkedInAt: checkedIn.get(t.id)?.toISOString() ?? null,
  }));
}
