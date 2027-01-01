import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import type { Prisma } from '@prisma/client';
import { sellingCompany } from '@/lib/release-seller';
import { canSellRelease } from '@/lib/see/eligibility';

/**
 * Drops: content an artist sells once (a single, an EP, a bundle), at a fixed
 * price or pay-what-you-want with a minimum. Buying a drop unlocks its content
 * for good. Payment goes through the one-time purchase path (src/lib/purchases.ts).
 */

export const DROP_STATUS = {
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  ARCHIVED: 'ARCHIVED',
} as const;

export const DROP_PRICE_TYPES = ['FIXED', 'PAY_WHAT_YOU_WANT'] as const;
export type DropPriceType = (typeof DROP_PRICE_TYPES)[number];

/** Stripe's smallest card charge in USD. */
export const MIN_DROP_PRICE_CENTS = 50;
/** Upper bound on a single drop payment, so a typo can't charge a fan thousands. */
export const MAX_DROP_PAYMENT_CENTS = 100_000;

export class DropError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'DropError';
  }
}

export function toCents(value: { toString(): string } | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Math.round(parseFloat(value.toString()) * 100);
}

const priceDollars = z
  .number()
  .finite()
  .refine(v => Math.round(v * 100) >= MIN_DROP_PRICE_CENTS, {
    message: `Price must be at least $${(MIN_DROP_PRICE_CENTS / 100).toFixed(2)}`,
  })
  .refine(v => Math.round(v * 100) <= MAX_DROP_PAYMENT_CENTS, {
    message: `Price must be at most $${(MAX_DROP_PAYMENT_CENTS / 100).toFixed(2)}`,
  });

const dropFields = {
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish(),
  priceType: z.enum(DROP_PRICE_TYPES),
  price: priceDollars,
  startsAt: z.coerce.date(),
  presaleStartsAt: z.coerce.date().nullish(),
  memberDiscountPercent: z.number().int().min(1).max(90).nullish(),
  endsAt: z.coerce.date().nullish(),
  quantityLimit: z.number().int().min(1).max(1_000_000).nullish(),
  contentIds: z.array(z.string().min(1)).min(1).max(50),
  status: z.enum([DROP_STATUS.DRAFT, DROP_STATUS.PUBLISHED]).optional(),
};

export const createDropSchema = z
  .object(dropFields)
  .strict()
  .refine(d => !d.endsAt || d.endsAt > d.startsAt, {
    message: 'endsAt must be after startsAt',
    path: ['endsAt'],
  })
  .refine(d => !d.presaleStartsAt || d.presaleStartsAt < d.startsAt, {
    message: 'presaleStartsAt must be before startsAt',
    path: ['presaleStartsAt'],
  });

export const updateDropSchema = z
  .object({
    ...dropFields,
    seeRecordingId: z.string().min(1),
    /** Sonic Rights releases only: the company that sells it, or null for the artist. */
    sellerCompanyId: z.string().min(1).nullable(),
    status: z.enum([DROP_STATUS.DRAFT, DROP_STATUS.PUBLISHED, DROP_STATUS.ARCHIVED]),
  })
  .partial()
  .strict();

export type CreateDropInput = z.infer<typeof createDropSchema>;
export type UpdateDropInput = z.infer<typeof updateDropSchema>;

/** Content in a drop must be the artist's own, and not already free to everyone. */
async function assertSellableContent(artistId: string, contentIds: string[]): Promise<void> {
  const unique = Array.from(new Set(contentIds));
  const owned = await prisma.content.findMany({
    where: { id: { in: unique }, artistId },
    select: { id: true, visibility: true },
  });

  if (owned.length !== unique.length) {
    throw new DropError('Some content was not found', 400);
  }

  if (owned.some(c => c.visibility === 'PUBLIC')) {
    throw new DropError('Public content is already free; make it private before selling it', 400);
  }
}

export async function createDrop(artistId: string, input: CreateDropInput) {
  await assertSellableContent(artistId, input.contentIds);

  const id = crypto.randomUUID();
  return prisma.drops.create({
    data: {
      id,
      artistId,
      title: input.title,
      description: input.description ?? null,
      priceType: input.priceType,
      price: toCents(input.price) / 100,
      startsAt: input.startsAt,
      presaleStartsAt: input.presaleStartsAt ?? null,
      memberDiscountPercent: input.memberDiscountPercent ?? null,
      endsAt: input.endsAt ?? null,
      quantityLimit: input.quantityLimit ?? null,
      status: input.status ?? DROP_STATUS.DRAFT,
      drop_content: {
        create: Array.from(new Set(input.contentIds)).map(contentId => ({ contentId })),
      },
    },
    include: { drop_content: { select: { contentId: true } } },
  });
}

export async function updateDrop(artistId: string, dropId: string, input: UpdateDropInput) {
  const drop = await prisma.drops.findUnique({ where: { id: dropId } });
  if (!drop || drop.artistId !== artistId) {
    throw new DropError('Drop not found', 404);
  }

  // Once someone has paid, or is paying, what they buy must not change under them.
  const claimed = claimedUnits(drop);
  if (
    claimed > 0 &&
    (input.price !== undefined ||
      input.priceType !== undefined ||
      input.memberDiscountPercent !== undefined ||
      input.contentIds !== undefined)
  ) {
    throw new DropError('Price and content cannot change after the first sale', 409);
  }

  if (input.quantityLimit != null && input.quantityLimit < claimed) {
    throw new DropError(
      'Quantity limit cannot be below the number already sold or in checkout',
      400
    );
  }

  const startsAt = input.startsAt ?? drop.startsAt;
  const endsAt = input.endsAt === undefined ? drop.endsAt : input.endsAt;
  if (endsAt && endsAt <= startsAt) {
    throw new DropError('endsAt must be after startsAt', 400);
  }
  const presaleStartsAt =
    input.presaleStartsAt === undefined ? drop.presaleStartsAt : input.presaleStartsAt;
  if (presaleStartsAt && presaleStartsAt >= startsAt) {
    throw new DropError('presaleStartsAt must be before startsAt', 400);
  }

  if (input.contentIds) {
    await assertSellableContent(artistId, input.contentIds);
  }

  const sellerCompanyId =
    input.sellerCompanyId === undefined ? drop.sellerCompanyId : input.sellerCompanyId;
  if (input.sellerCompanyId !== undefined && input.sellerCompanyId !== drop.sellerCompanyId) {
    if (!drop.seeReleaseId) {
      throw new DropError('Only a release from Sonic Launchpad can be sold by a company', 400);
    }
    // Each order keeps the seller it was made with, so this only affects later sales.
    if (drop.status === DROP_STATUS.PUBLISHED) {
      throw new DropError('Take this release off sale before changing who sells it', 409);
    }
  }

  if (input.seeRecordingId && (!drop.seeReleaseId || !input.contentIds)) {
    throw new DropError('Confirm the recording together with its private audio', 400);
  }
  if (drop.seeReleaseId) {
    if (
      (input.priceType ?? drop.priceType) !== 'FIXED' ||
      drop.currency !== 'usd' ||
      input.memberDiscountPercent ||
      presaleStartsAt
    ) {
      throw new DropError(
        'This release requires a fixed USD price without discounts or presale',
        400
      );
    }
    if (input.contentIds && input.status !== DROP_STATUS.PUBLISHED) {
      throw new DropError('Confirm the recording and media when publishing this release', 400);
    }
    if (
      (input.contentIds || input.price !== undefined) &&
      (await prisma.purchases.findFirst({
        where: { seeReleaseId: drop.seeReleaseId },
        select: { id: true },
      }))
    ) {
      throw new DropError('Price and media are locked after the first order', 409);
    }
    const publishing = (input.status ?? drop.status) === DROP_STATUS.PUBLISHED;
    if (
      sellerCompanyId &&
      (publishing || input.sellerCompanyId) &&
      !(await sellingCompany(artistId, sellerCompanyId))
    ) {
      throw new DropError('You are not on the roster of the company that sells this release', 409);
    }
    if (publishing) {
      if (toCents(input.price ?? drop.price) < MIN_DROP_PRICE_CENTS) {
        throw new DropError('Set a price before publishing this release', 400);
      }
      const allowed = await canSellRelease(drop.seeReleaseId, artistId, dropId, {
        contentIds: input.contentIds,
        recordingId: input.seeRecordingId,
      });
      if (!allowed) {
        throw new DropError(
          'This release can’t go on sale yet. It needs one private recording and Streetlight’s approval of its rights',
          409
        );
      }
    }
  }

  return prisma.drops
    .update({
      where: {
        id: dropId,
        ...(drop.seeReleaseId ? { updatedAt: drop.updatedAt } : {}),
        // Recheck the counts read above if a concurrent checkout can invalidate the cap.
        ...(input.quantityLimit != null
          ? { soldCount: drop.soldCount, reservedCount: drop.reservedCount }
          : {}),
      },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description ?? null } : {}),
        ...(input.priceType !== undefined ? { priceType: input.priceType } : {}),
        ...(input.price !== undefined ? { price: toCents(input.price) / 100 } : {}),
        ...(input.startsAt !== undefined ? { startsAt: input.startsAt } : {}),
        ...(input.presaleStartsAt !== undefined
          ? { presaleStartsAt: input.presaleStartsAt ?? null }
          : {}),
        ...(input.memberDiscountPercent !== undefined
          ? { memberDiscountPercent: input.memberDiscountPercent ?? null }
          : {}),
        ...(input.endsAt !== undefined ? { endsAt: input.endsAt ?? null } : {}),
        ...(input.quantityLimit !== undefined
          ? { quantityLimit: input.quantityLimit ?? null }
          : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.sellerCompanyId !== undefined ? { sellerCompanyId } : {}),
        ...(input.contentIds
          ? {
              drop_content: {
                deleteMany: {},
                create: Array.from(new Set(input.contentIds)).map(contentId => ({ contentId })),
              },
            }
          : {}),
      },
      include: { drop_content: { select: { contentId: true } } },
    })
    .catch((error: unknown) => {
      // The conditional where no longer matched: a checkout, sale or another edit
      // changed the drop after it was read. Ask the artist to refresh, not a 500.
      if ((error as { code?: string } | null)?.code === 'P2025') {
        throw new DropError('This drop changed. Please refresh and try again', 409);
      }
      throw error;
    });
}

/**
 * presale: in the members-only window before startsAt. Members may buy;
 * everyone else sees it as coming soon.
 */
export type DropAvailability =
  | 'on_sale'
  | 'presale'
  | 'not_started'
  | 'ended'
  | 'sold_out'
  | 'unavailable';

/** Units paid for plus units held by checkouts still in progress. */
export function claimedUnits(drop: { soldCount: number; reservedCount?: number | null }): number {
  return drop.soldCount + (drop.reservedCount ?? 0);
}

export function getDropAvailability(
  drop: {
    status: string;
    startsAt: Date;
    presaleStartsAt?: Date | null;
    endsAt: Date | null;
    quantityLimit: number | null;
    soldCount: number;
    reservedCount?: number | null;
  },
  now: Date = new Date()
): DropAvailability {
  if (drop.status !== DROP_STATUS.PUBLISHED) return 'unavailable';
  const inPresale = Boolean(drop.presaleStartsAt && now >= drop.presaleStartsAt);
  if (now < drop.startsAt && !inPresale) return 'not_started';
  if (drop.endsAt && now >= drop.endsAt) return 'ended';
  if (drop.quantityLimit != null && claimedUnits(drop) >= drop.quantityLimit) return 'sold_out';
  return now < drop.startsAt ? 'presale' : 'on_sale';
}

/** A fan with an active membership (any tier) of the artist: who may buy in a presale. */
export async function isActiveMember(fanId: string, artistId: string): Promise<boolean> {
  const membership = await prisma.subscriptions.findFirst({
    where: { fanId, artistId, status: 'ACTIVE' },
    select: { id: true },
  });
  return Boolean(membership);
}

/**
 * The amount a fan pays for a drop, in cents. A fixed drop takes no amount from
 * the fan; a pay-what-you-want drop takes any amount from the minimum up to
 * MAX_DROP_PAYMENT_CENTS, defaulting to the minimum.
 */
/**
 * The drop's price (or pay-what-you-want minimum) for a member: the member
 * discount off, never under Stripe's minimum charge.
 */
export function memberPriceCents(drop: {
  price: { toString(): string };
  memberDiscountPercent?: number | null;
}): number {
  const priceCents = toCents(drop.price);
  const discount = drop.memberDiscountPercent ?? 0;
  if (discount <= 0) return priceCents;
  return Math.max(MIN_DROP_PRICE_CENTS, Math.round((priceCents * (100 - discount)) / 100));
}

/**
 * What the fan pays: the fixed price, or their chosen amount at or above the
 * minimum. A member gets the member price (see memberPriceCents) instead.
 */
export function resolveDropAmountCents(
  drop: {
    priceType: string;
    price: { toString(): string };
    memberDiscountPercent?: number | null;
  },
  requestedCents?: number,
  options: { member?: boolean } = {}
): number {
  const priceCents = options.member ? memberPriceCents(drop) : toCents(drop.price);

  if (drop.priceType !== 'PAY_WHAT_YOU_WANT') {
    if (requestedCents !== undefined) {
      throw new DropError('This drop has a fixed price', 400);
    }
    return priceCents;
  }

  if (requestedCents === undefined) return priceCents;

  if (!Number.isInteger(requestedCents)) {
    throw new DropError('Amount must be in whole cents', 400);
  }
  if (requestedCents < priceCents) {
    throw new DropError(`Amount must be at least $${(priceCents / 100).toFixed(2)}`, 400);
  }
  if (requestedCents > MAX_DROP_PAYMENT_CENTS) {
    throw new DropError(
      `Amount must be at most $${(MAX_DROP_PAYMENT_CENTS / 100).toFixed(2)}`,
      400
    );
  }
  return requestedCents;
}

/** What a fan may see of a drop before buying it: no file URLs. */
export function toPublicDrop(drop: {
  id: string;
  artistId: string;
  title: string;
  description: string | null;
  priceType: string;
  price: { toString(): string };
  currency: string;
  startsAt: Date;
  presaleStartsAt?: Date | null;
  memberDiscountPercent?: number | null;
  endsAt: Date | null;
  quantityLimit: number | null;
  soldCount: number;
  reservedCount?: number | null;
  status: string;
  drop_content?: Array<{ contentId: string }>;
}) {
  return {
    id: drop.id,
    artistId: drop.artistId,
    title: drop.title,
    description: drop.description,
    priceType: drop.priceType,
    price: toCents(drop.price) / 100,
    currency: drop.currency,
    startsAt: drop.startsAt,
    presaleStartsAt: drop.presaleStartsAt ?? null,
    memberDiscountPercent: drop.memberDiscountPercent ?? null,
    memberPrice: drop.memberDiscountPercent ? memberPriceCents(drop) / 100 : null,
    endsAt: drop.endsAt,
    remaining:
      drop.quantityLimit != null ? Math.max(drop.quantityLimit - claimedUnits(drop), 0) : null,
    itemCount: drop.drop_content?.length ?? 0,
    availability: getDropAvailability(drop),
  };
}

// ---------------------------------------------------------------------------
// Stock. A checkout holds one unit (reservedCount) from the moment it is
// created until it is paid (moves to soldCount) or fails or expires (released).
// The hold is taken with one conditional UPDATE, so two fans can never both
// get the last unit of a capped drop.
// ---------------------------------------------------------------------------

/**
 * The terms a fan agreed to at checkout: the price and the exact media. Inventory
 * changes (other fans' holds and sales) are not part of the offer.
 */
export interface DropOffer {
  priceCents: number;
  contentKey: string;
}

/** Stable key for a drop's media set. */
export function dropContentKey(contentIds: string[]): string {
  return Array.from(new Set(contentIds)).sort().join(',');
}

type ReserveDb = Pick<typeof prisma, '$executeRaw' | '$queryRaw' | 'drop_content'> & {
  $transaction?: (fn: (tx: Prisma.TransactionClient) => Promise<boolean>) => Promise<boolean>;
};

/**
 * Hold one unit of a drop for a checkout. Returns false when the offer changed,
 * is not on sale or every unit is already sold or held. `presale` lets the hold be
 * taken in the presale window; the caller has already checked the fan is a
 * member.
 */
export async function reserveDropUnit(
  dropId: string,
  presale = false,
  expectedOffer?: DropOffer,
  db: ReserveDb = prisma
): Promise<boolean> {
  if (expectedOffer) {
    // Lock the drop first, then read its media in a later statement. Under READ
    // COMMITTED a subquery in the UPDATE would keep the statement's original
    // snapshot and could approve media an artist replaced while we waited.
    // Inside a caller's transaction, lock and read there so its rows stay
    // visible; otherwise open a transaction to hold the lock.
    const inTransaction = (fn: (tx: ReserveDb) => Promise<boolean>) =>
      db.$transaction ? db.$transaction(tx => fn(tx)) : fn(db);
    return inTransaction(async tx => {
      const locked = await tx.$queryRaw<{ price: unknown }[]>`
        SELECT ROUND("price" * 100)::int AS price FROM "drops" WHERE "id" = ${dropId} FOR UPDATE`;
      if (!locked.length || Number(locked[0].price) !== expectedOffer.priceCents) return false;
      const media = await tx.drop_content.findMany({
        where: { dropId },
        select: { contentId: true },
      });
      if (dropContentKey(media.map(row => row.contentId)) !== expectedOffer.contentKey) return false;
      return reserveDropUnit(dropId, presale, undefined, tx);
    });
  }
  // Prisma stores UTC wall times in TIMESTAMP(3) columns but binds Date as
  // timestamptz. Normalize both inputs explicitly, including across DST.
  // Advance the version even for two changes within the same millisecond.
  const updated = await db.$executeRaw`
    UPDATE "drops"
    SET "reservedCount" = "reservedCount" + 1,
        "updatedAt" = GREATEST(clock.utc_now, "updatedAt" + INTERVAL '1 millisecond')
    FROM (SELECT date_trunc('milliseconds', NOW() AT TIME ZONE 'UTC') AS utc_now) AS clock
    WHERE "id" = ${dropId}
      AND "status" = 'PUBLISHED'
      AND ("startsAt" <= clock.utc_now
        OR (${presale} AND "presaleStartsAt" IS NOT NULL AND "presaleStartsAt" <= clock.utc_now))
      AND ("endsAt" IS NULL OR "endsAt" > clock.utc_now)
      AND ("quantityLimit" IS NULL OR "soldCount" + "reservedCount" < "quantityLimit")
      AND NOT EXISTS (
        SELECT 1 FROM "drop_content" dc
        JOIN "content" c ON c."id" = dc."contentId"
        WHERE dc."dropId" = "drops"."id" AND c."status" = 'REJECTED')
  `;
  return updated === 1;
}

/** Give back a unit held by a checkout that failed or expired. */
export async function releaseDropUnit(
  dropId: string,
  db: Pick<typeof prisma, 'drops'> = prisma
): Promise<void> {
  await db.drops.updateMany({
    where: { id: dropId, reservedCount: { gt: 0 } },
    data: { reservedCount: { decrement: 1 } },
  });
}

/**
 * Count a paid unit as sold. When the checkout still held its unit, the hold
 * becomes the sale. Late payments without a hold can use only free capacity.
 * The caller must handle a failed conversion in the same transaction.
 */
export async function confirmDropUnit(
  dropId: string,
  heldUnit: boolean,
  db: Pick<typeof prisma, '$executeRaw'>
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "drops"
    SET "soldCount" = "soldCount" + 1,
        "reservedCount" = "reservedCount" - ${heldUnit ? 1 : 0}::integer,
        "updatedAt" = GREATEST(
          date_trunc('milliseconds', NOW() AT TIME ZONE 'UTC'),
          "updatedAt" + INTERVAL '1 millisecond'
        )
    WHERE "id" = ${dropId}
      AND CASE WHEN ${heldUnit} THEN "reservedCount" > 0
               ELSE "quantityLimit" IS NULL OR "soldCount" + "reservedCount" < "quantityLimit"
          END
  `;
  return count === 1;
}
