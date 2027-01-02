import { mayUseAccount } from '@/lib/account-status';
import { feeRateFor } from '@/lib/artist-plan';
import { sellingCompany } from '@/lib/release-seller';
import { returnPlatformFee } from '@/lib/platform-fee-return';
import crypto from 'crypto';
import { checkRefundAmount, holdEarlyRefund, matchEarlyRefund } from '@/lib/see/early-refunds';
import { holdPeriodForReview, recordPaidDrop, recordRefund } from '@/lib/see/settlements';
import Stripe from 'stripe';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { canSellRelease, hasVerifiedMarket, PILOT_TERRITORY } from '@/lib/see/eligibility';
import {
  calculatePlatformFeeCents,
  createOneTimeCheckoutSession,
  createOrRetrieveCustomer,
  PLATFORM_FEE_RATE,
  stripe,
} from '@/lib/stripe';
import {
  confirmDropUnit,
  DropError,
  dropContentKey,
  type DropOffer,
  getDropAvailability,
  isActiveMember,
  releaseDropUnit,
  reserveDropUnit,
  resolveDropAmountCents,
} from '@/lib/drops';
import {
  confirmEventTicket,
  EVENT_TICKET,
  eventsEnabled,
  getEventAvailability,
  refundEventTicket,
  releaseEventTicket,
  reserveEventTicket,
} from '@/lib/events';
import { joinFanList } from '@/lib/fan-list';
import { emailCanceledTicketRefund } from '@/lib/canceled-tickets';
import { emitMarketingEvent, type MarketingEventType } from '@/lib/marketing-events';

/**
 * One-time purchases: a fan pays once for an item (a drop, a presale, a
 * listening-party ticket) on the seller's Stripe Connect account. The seller is
 * the artist, except for a release their company sells (src/lib/release-seller.ts).
 *
 * The price always comes from the server (an item resolver), never from the
 * client. New item types (drops, presales) register a resolver below.
 */

export const PURCHASE_STATUS = {
  PENDING: 'PENDING',
  PAID: 'PAID',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED',
  REFUNDED: 'REFUNDED',
  REVIEW: 'REVIEW',
} as const;

/** Marks a Checkout Session / PaymentIntent as belonging to a purchase. */
export const PURCHASE_METADATA_KIND = 'one_time_purchase';

export const PURCHASE_ITEM_TYPES = ['DROP', 'LIVE_STREAM_TICKET', 'EVENT_TICKET'] as const;
export type PurchaseItemType = (typeof PURCHASE_ITEM_TYPES)[number];

export interface ResolvedPurchaseItem {
  seeReleaseId?: string;
  dropOffer?: DropOffer;
  /** The company that sells it. Unset when the artist does. */
  sellerCompanyId?: string;
  artistId: string;
  title: string;
  description?: string;
  amountCents: number;
  currency: string;
  /** Where the fan returns to if they cancel checkout. */
  cancelPath: string;
  /** Bought in a members-only presale window. */
  presale?: boolean;
}

/**
 * How long a fan has to finish paying. Stripe's minimum is 30 minutes; a
 * minute more absorbs clock drift. A drop checkout holds a unit for this long.
 */
export const CHECKOUT_EXPIRY_MS = 31 * 60 * 1000;

export class PurchaseError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'PurchaseError';
  }
}

function decimalToCents(value: { toString(): string } | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return Math.round(parseFloat(value.toString()) * 100);
}

export interface ResolveItemOptions {
  /** Amount the fan chose, in cents. Only pay-what-you-want items accept one. */
  amountCents?: number;
  /** The buyer, for items only some fans may buy yet (a drop in presale). */
  fanId?: string;
}

type ItemResolver = (itemId: string, options: ResolveItemOptions) => Promise<ResolvedPurchaseItem>;

const DROP_UNAVAILABLE_MESSAGES = {
  not_started: 'This drop is not on sale yet',
  ended: 'This drop is no longer on sale',
  sold_out: 'This drop is sold out',
  unavailable: 'Item not found',
} as const;

const itemResolvers: Record<PurchaseItemType, ItemResolver> = {
  // A drop: fixed price, or pay-what-you-want at or above its minimum.
  async DROP(itemId, { amountCents, fanId }) {
    const drop = await prisma.drops.findUnique({ where: { id: itemId } });
    if (!drop) {
      throw new PurchaseError('Item not found', 404);
    }

    const availability = getDropAvailability(drop);
    const presale = availability === 'presale';
    // Membership only matters for a presale or a member discount; skip the lookup otherwise.
    const member =
      (presale || Boolean(drop.memberDiscountPercent)) && fanId
        ? await isActiveMember(fanId, drop.artistId)
        : false;
    if (presale && !member) {
      throw new PurchaseError('This drop is in presale for members only', 403);
    }
    if (availability !== 'on_sale' && !presale) {
      throw new PurchaseError(
        DROP_UNAVAILABLE_MESSAGES[availability],
        availability === 'unavailable' ? 404 : 400
      );
    }

    if (
      drop.seeReleaseId &&
      (drop.currency !== 'usd' ||
        drop.priceType !== 'FIXED' ||
        !(await hasVerifiedMarket(fanId)) ||
        !(await canSellRelease(drop.seeReleaseId, drop.artistId, drop.id)))
    ) {
      throw new PurchaseError('This release is unavailable for purchase', 409);
    }
    // Content an admin took down can no longer be opened, so don't sell it.
    const removed = await prisma.content.findFirst({
      where: { status: 'REJECTED', drop_content: { some: { dropId: drop.id } } },
      select: { id: true },
    });
    if (removed) {
      throw new PurchaseError('This drop is unavailable for purchase', 409);
    }
    let resolvedCents: number;
    try {
      resolvedCents = resolveDropAmountCents(drop, amountCents, { member });
    } catch (error) {
      if (error instanceof DropError) {
        throw new PurchaseError(error.message, error.status);
      }
      throw error;
    }

    return {
      ...(drop.seeReleaseId
        ? {
            seeReleaseId: drop.seeReleaseId,
            ...(drop.sellerCompanyId ? { sellerCompanyId: drop.sellerCompanyId } : {}),
            dropOffer: {
              priceCents: decimalToCents(drop.price),
              contentKey: dropContentKey(
                (
                  await prisma.drop_content.findMany({
                    where: { dropId: drop.id },
                    select: { contentId: true },
                  })
                ).map(row => row.contentId)
              ),
            },
          }
        : {}),
      artistId: drop.artistId,
      title: drop.title,
      description: drop.description ?? undefined,
      amountCents: resolvedCents,
      currency: drop.currency,
      cancelPath: `/artist/${drop.artistId}?canceled=true`,
      presale,
    };
  },

  // A ticket to a paid scheduled live stream (listening party). Stream access
  // is not yet gated on the ticket; that is a later change.
  async LIVE_STREAM_TICKET(itemId, { amountCents: requested }) {
    if (requested !== undefined) {
      throw new PurchaseError('This item has a fixed price', 400);
    }

    const stream = await prisma.live_streams.findUnique({ where: { id: itemId } });

    if (!stream) {
      throw new PurchaseError('Item not found', 404);
    }
    if (['ENDED', 'CANCELED', 'CANCELLED'].includes(stream.status)) {
      throw new PurchaseError('This event is no longer on sale', 400);
    }

    const amountCents = decimalToCents(stream.paymentAmount);
    if (!stream.requiresPayment || amountCents <= 0) {
      throw new PurchaseError('This event does not sell tickets', 400);
    }

    return {
      artistId: stream.artistId,
      title: `Ticket: ${stream.title}`,
      description: stream.description ?? undefined,
      amountCents,
      currency: 'usd',
      cancelPath: `/artist/${stream.artistId}?canceled=true`,
    };
  },

  EVENT_TICKET: (itemId, options) => resolveEventTicket(itemId, options),
};

const EVENT_UNAVAILABLE_MESSAGES = {
  not_started: 'Tickets are not on sale yet',
  ended: 'Ticket sales for this event have closed',
  sold_out: 'This event is sold out',
  unavailable: 'Item not found',
} as const;

// A ticket to an in-person event (src/lib/events.ts). Fixed price; a members'
// presale may open before general sales.
async function resolveEventTicket(
  itemId: string,
  { amountCents: requested, fanId }: ResolveItemOptions
): Promise<ResolvedPurchaseItem> {
  if (!eventsEnabled()) {
    throw new PurchaseError('Item not found', 404);
  }
  if (requested !== undefined) {
    throw new PurchaseError('This item has a fixed price', 400);
  }
  const event = await prisma.events.findUnique({ where: { id: itemId } });
  if (!event) {
    throw new PurchaseError('Item not found', 404);
  }
  const availability = getEventAvailability(event);
  const presale = availability === 'presale';
  if (presale && !(fanId && (await isActiveMember(fanId, event.artistId)))) {
    throw new PurchaseError('Tickets are in presale for members only', 403);
  }
  if (availability !== 'on_sale' && !presale) {
    throw new PurchaseError(
      EVENT_UNAVAILABLE_MESSAGES[availability],
      availability === 'unavailable' ? 404 : 400
    );
  }
  return {
    artistId: event.artistId,
    title: `Ticket: ${event.title}`,
    description: `${event.venueName}, ${event.city}`,
    amountCents: decimalToCents(event.ticketPrice),
    currency: event.currency,
    cancelPath: `/events/${event.id}?canceled=true`,
    presale,
  };
}

export async function resolvePurchaseItem(
  itemType: PurchaseItemType,
  itemId: string,
  options: ResolveItemOptions = {}
): Promise<ResolvedPurchaseItem> {
  const resolver = itemResolvers[itemType];
  if (!resolver) {
    throw new PurchaseError('Unsupported item type', 400);
  }
  return resolver(itemId, options);
}

/** True when the fan has a paid, unrefunded purchase of the item. */
export async function hasPaidPurchase(
  fanId: string,
  itemType: PurchaseItemType,
  itemId: string
): Promise<boolean> {
  const paid = await prisma.purchases.findFirst({
    where: { fanId, itemType, itemId, status: PURCHASE_STATUS.PAID },
    select: { id: true },
  });
  return Boolean(paid);
}

export interface CreatePurchaseCheckoutInput {
  fan: { id: string; email: string; displayName: string };
  itemType: PurchaseItemType;
  itemId: string;
  /** Pay-what-you-want amount in cents; omit for fixed-price items. */
  amountCents?: number;
  /** The fan ticked "join the artist's fan list" at checkout. */
  joinFanList?: boolean;
  baseUrl: string;
}

/**
 * Create a PENDING purchase and a Stripe Checkout Session for it.
 * Returns the URL to send the fan to.
 */
export async function createPurchaseCheckout(
  input: CreatePurchaseCheckoutInput
): Promise<{ purchaseId: string; checkoutUrl: string }> {
  const { fan, itemType, itemId, baseUrl } = input;
  const item = await resolvePurchaseItem(itemType, itemId, {
    amountCents: input.amountCents,
    fanId: fan.id,
  });

  if (item.artistId === fan.id) {
    throw new PurchaseError('You cannot buy your own item', 400);
  }

  const artist = await prisma.artists.findUnique({
    where: { userId: item.artistId },
    include: { users: { select: { status: true } } },
  });
  if (artist?.users && !mayUseAccount(artist.users.status)) {
    throw new PurchaseError('This artist is no longer selling', 409);
  }
  const company = item.sellerCompanyId
    ? await sellingCompany(item.artistId, item.sellerCompanyId)
    : null;
  if (item.sellerCompanyId && !company) {
    // The artist left the roster, so the company can no longer sell for them.
    throw new PurchaseError('This release is unavailable for purchase', 409);
  }
  const seller = company ?? artist;
  if (!artist || !seller?.stripeAccountId || !seller.isStripeOnboarded) {
    throw new PurchaseError(
      `${company?.name ?? 'Artist'} is not set up to receive payments`,
      400
    );
  }
  const sellerAccountId = seller.stripeAccountId;

  if (await hasPaidPurchase(fan.id, itemType, itemId)) {
    throw new PurchaseError('You already own this', 409);
  }
  // A charged payment held for review is not access yet, but a second checkout
  // would charge the fan twice for the same item.
  if (
    await prisma.purchases.findFirst({
      where: { fanId: fan.id, itemType, itemId, status: PURCHASE_STATUS.REVIEW },
      select: { id: true },
    })
  ) {
    throw new PurchaseError(
      'We are checking your payment for this. You will get it, or a full refund, within two business days.',
      409
    );
  }

  // A drop checkout holds one unit until it is paid, fails or expires, so the
  // last unit of a capped drop can't be sold twice.
  const holdsDropUnit = itemType === 'DROP';
  if (holdsDropUnit && !(await reserveDropUnit(itemId, item.presale === true, item.dropOffer))) {
    // A failed conditional hold can also mean the offer changed or closed.
    // Explain the current state without retrying against a different version.
    const current = await prisma.drops.findUnique({ where: { id: itemId } });
    const availability = current ? getDropAvailability(current) : 'unavailable';
    if (availability === 'on_sale' || availability === 'presale') {
      throw new PurchaseError('This drop changed. Please refresh and try again', 409);
    }
    throw new PurchaseError(
      DROP_UNAVAILABLE_MESSAGES[availability],
      availability === 'unavailable' ? 404 : 409
    );
  }
  // An event ticket checkout holds a place the same way.
  const holdsEventTicket = itemType === EVENT_TICKET;
  if (
    holdsEventTicket &&
    !(await reserveEventTicket(itemId, item.presale === true, item.amountCents))
  ) {
    // Sold out, or the artist changed the price since it was read.
    const current = await prisma.events.findUnique({
      where: { id: itemId },
      select: { ticketPrice: true },
    });
    if (current && decimalToCents(current.ticketPrice) !== item.amountCents) {
      throw new PurchaseError('The ticket price just changed. Please try again', 409);
    }
    throw new PurchaseError('This event is sold out', 409);
  }

  const purchaseId = crypto.randomUUID();
  // An artist's plan lowers the fee on their own sales only. A company pays the standard rate.
  const platformFeeCents = calculatePlatformFeeCents(
    item.amountCents,
    company ? PLATFORM_FEE_RATE : feeRateFor(artist)
  );

  const releaseHold = async () => {
    if (holdsEventTicket) {
      await releaseEventTicket(itemId).catch(releaseError =>
        console.error('Failed to release event ticket:', releaseError)
      );
    }
    if (!holdsDropUnit) return;
    await releaseDropUnit(itemId).catch(releaseError =>
      console.error('Failed to release drop unit:', releaseError)
    );
  };

  try {
    const purchaseData = {
      id: purchaseId,
      ...(item.seeReleaseId ? { seeReleaseId: item.seeReleaseId } : {}),
      fanId: fan.id,
      artistId: item.artistId,
      itemType,
      itemId,
      title: item.title,
      amount: item.amountCents / 100,
      currency: item.currency,
      platformFee: platformFeeCents / 100,
      status: PURCHASE_STATUS.PENDING,
      stripeAccountId: sellerAccountId,
      ...(company ? { sellerCompanyId: company.id } : {}),
    };
    if (item.seeReleaseId && holdsDropUnit) {
      // Share the drop lock with content deletion so an order cannot appear after the
      // media check and before the row is gone.
      await prisma.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "drops" WHERE id = ${itemId} FOR UPDATE`;
        const offer = await tx.drop_content.findFirst({
          where: {
            dropId: itemId,
            drops: { seeReleaseId: item.seeReleaseId, sellerCompanyId: company?.id ?? null },
          },
          select: { contentId: true },
        });
        if (!offer) throw new PurchaseError('This release is unavailable for purchase', 409);
        await tx.purchases.create({ data: purchaseData });
      });
    } else {
      await prisma.purchases.create({ data: purchaseData });
    }
  } catch (error) {
    await releaseHold();
    throw error;
  }

  try {
    const customerId = await createOrRetrieveCustomer(
      fan.email,
      fan.displayName,
      sellerAccountId
    );

    const session = await createOneTimeCheckoutSession({
      purchaseId,
      ...(item.seeReleaseId ? { requireBillingAddress: true } : {}),
      title: item.title,
      description: item.description,
      amountCents: item.amountCents,
      platformFeeCents,
      currency: item.currency,
      customerId,
      stripeAccountId: sellerAccountId,
      successUrl: `${baseUrl}/dashboard/fan?purchase=success&session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${baseUrl}${item.cancelPath}`,
      expiresAt: new Date(Date.now() + CHECKOUT_EXPIRY_MS),
      metadata: {
        kind: PURCHASE_METADATA_KIND,
        purchaseId,
        fanId: fan.id,
        artistId: item.artistId,
        itemType,
        itemId,
      },
    });

    await prisma.purchases.update({
      where: { id: purchaseId },
      data: { stripeCheckoutSessionId: session.id },
    });

    if (input.joinFanList) {
      // The fan opted in; a failure here must not block their checkout.
      await joinFanList(item.artistId, fan.id, 'PURCHASE').catch(joinError =>
        console.error('Failed to add buyer to fan list:', joinError)
      );
    }

    return { purchaseId, checkoutUrl: session.url };
  } catch (error) {
    const failed = await prisma.purchases
      .updateMany({
        where: { id: purchaseId, status: PURCHASE_STATUS.PENDING },
        data: { status: PURCHASE_STATUS.FAILED },
      })
      .catch(updateError => {
        console.error('Failed to mark purchase failed:', updateError);
        return { count: 0 };
      });
    if (failed.count === 1) {
      await releaseHold();
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Webhook handling. Each handler is safe to run more than once for the same
// event: state changes are guarded on the current status.
// ---------------------------------------------------------------------------

export function isPurchaseCheckoutSession(session: Stripe.Checkout.Session): boolean {
  return (
    session.mode === 'payment' &&
    session.metadata?.kind === PURCHASE_METADATA_KIND &&
    Boolean(session.metadata?.purchaseId)
  );
}

function paymentIntentId(session: Stripe.Checkout.Session): string | null {
  const pi = session.payment_intent;
  if (!pi) return null;
  return typeof pi === 'string' ? pi : pi.id;
}

/**
 * A Connect event (one with `event.account`) may only touch purchases made on
 * that connected account. Events without an account (platform endpoint, or a
 * local test) cannot authorize a pilot purchase.
 */
function belongsToAccount(
  purchase: { id: string; stripeAccountId: string; seeReleaseId?: string | null },
  connectedAccountId: string | null | undefined
): boolean {
  if (!connectedAccountId) return !purchase.seeReleaseId;
  if (purchase.stripeAccountId === connectedAccountId) return true;
  console.error(
    `Purchase ${purchase.id} belongs to another Stripe account than the event's; ignoring`
  );
  return false;
}

async function findPurchaseForSession(
  session: Stripe.Checkout.Session,
  connectedAccountId?: string | null
) {
  const purchaseId = session.metadata?.purchaseId;
  if (!purchaseId) return null;

  const purchase = await prisma.purchases.findUnique({ where: { id: purchaseId } });
  if (!purchase) {
    // Our own metadata points at a row we don't have: retrying won't help.
    console.error(`Purchase ${purchaseId} from checkout session ${session.id} not found`);
    return null;
  }

  if (!belongsToAccount(purchase, connectedAccountId)) return null;

  if (purchase.stripeCheckoutSessionId && purchase.stripeCheckoutSessionId !== session.id) {
    console.error(`Checkout session ${session.id} does not match purchase ${purchaseId}; ignoring`);
    return null;
  }

  return purchase;
}

/** checkout.session.completed / checkout.session.async_payment_succeeded */
export async function handlePurchaseCheckoutPaid(
  session: Stripe.Checkout.Session,
  connectedAccountId?: string | null,
  paidAt = new Date()
): Promise<void> {
  if (session.payment_status !== 'paid') {
    // Delayed payment method: wait for checkout.session.async_payment_succeeded.
    return;
  }

  const purchase = await findPurchaseForSession(session, connectedAccountId);
  if (!purchase) return;

  if (purchase.seeReleaseId) {
    if (['PAID', 'REFUNDED', 'REVIEW'].includes(purchase.status)) return;
    let reviewReason: string | undefined;
    if (purchase.status !== PURCHASE_STATUS.PENDING) {
      reviewReason = 'LATE_PAYMENT';
    } else if (
      !paymentIntentId(session) ||
      session.amount_total !== decimalToCents(purchase.amount) ||
      session.currency !== 'usd' ||
      purchase.currency !== 'usd'
    ) {
      reviewReason = 'PAYMENT_MISMATCH';
    } else if (
      session.customer_details?.address?.country !== PILOT_TERRITORY ||
      !(await hasVerifiedMarket(purchase.fanId))
    ) {
      reviewReason = 'MARKET_UNVERIFIED';
    } else if (
      purchase.reviewReason ||
      !(await canSellRelease(purchase.seeReleaseId, purchase.artistId, purchase.itemId))
    ) {
      reviewReason = 'RELEASE_UNAVAILABLE';
    }

    if (reviewReason) {
      // Hold the payment for review without granting access or counting a sale.
      await prisma.$transaction(async tx => {
        await holdPeriodForReview(tx, purchase.seeReleaseId!, paidAt);
        const intent = paymentIntentId(session);
        // A mismatched payment is refunded against what was actually charged.
        const chargedCents = session.amount_total ?? decimalToCents(purchase.amount);
        const early = await matchEarlyRefund(tx, purchase, intent, chargedCents);
        const data = {
          status: early?.isFull ? PURCHASE_STATUS.REFUNDED : PURCHASE_STATUS.REVIEW,
          reviewReason,
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId: intent,
          paidAt,
          ...(early?.isFull ? { refundedAt: early.receivedAt } : {}),
        };
        const moved = await tx.purchases.updateMany({
          where: { id: purchase.id, status: PURCHASE_STATUS.PENDING },
          data,
        });
        if (moved.count) {
          await tx.drops.updateMany({
            where: { id: purchase.itemId, reservedCount: { gt: 0 } },
            data: { reservedCount: { decrement: 1 } },
          });
        } else {
          // Expiration may have released the reservation during the eligibility check.
          await tx.purchases.updateMany({
            where: { id: purchase.id, status: { in: ['EXPIRED', 'FAILED'] } },
            data,
          });
        }
      });
      return;
    }
  }

  const amountCents = session.amount_total ?? decimalToCents(purchase.amount);
  if (amountCents !== decimalToCents(purchase.amount)) {
    console.error(
      `Checkout session ${session.id} total ${amountCents} differs from purchase ${purchase.id}`
    );
  }

  // Only the first transition into PAID counts, so a duplicate or out-of-order
  // event can't credit the artist twice. A purchase still PENDING holds its
  // drop unit; one that already failed or expired gave it back.
  const paidData = {
    status: PURCHASE_STATUS.PAID,
    stripeCheckoutSessionId: session.id,
    stripePaymentIntentId: paymentIntentId(session),
    paidAt,
  };

  const isEventTicket = purchase.itemType === EVENT_TICKET;
  const creditArtist = async (db: Prisma.TransactionClient) => {
    if (purchase.sellerCompanyId) return; // The company's money, not the artist's.
    const artistEarnings =
      (decimalToCents(purchase.amount) - decimalToCents(purchase.platformFee)) / 100;

    await db.artists.update({
      where: { userId: purchase.artistId },
      data: { totalEarnings: { increment: artistEarnings } },
    });
  };

  // Returns whether the purchase held a unit, or null when it did not
  // transition (already paid, refunded, ...). For an event ticket the status
  // change and the ticket counter change commit together, so a failed counter
  // update is retried with the webhook and a refund can't land in between.
  const markPaid = async (db: Prisma.TransactionClient | typeof prisma) => {
    const early = purchase.seeReleaseId
      ? await matchEarlyRefund(db, purchase, paidData.stripePaymentIntentId, amountCents)
      : null;
    let held = true;
    let transitioned = await db.purchases.updateMany({
      where: {
        id: purchase.id,
        status: PURCHASE_STATUS.PENDING,
        ...(purchase.seeReleaseId ? { reviewReason: null } : {}),
      },
      data: early?.isFull
        ? { ...paidData, status: PURCHASE_STATUS.REFUNDED, refundedAt: early.receivedAt }
        : paidData,
    });
    if (transitioned.count !== 1 && purchase.seeReleaseId) {
      // A competing expiry may have released inventory since the eligibility check.
      // A webhook retry re-reads the purchase and routes late payment to review.
      const current = await db.purchases.findUniqueOrThrow({ where: { id: purchase.id } });
      if (
        current.status === PURCHASE_STATUS.EXPIRED ||
        current.status === PURCHASE_STATUS.FAILED ||
        (current.status === PURCHASE_STATUS.PENDING && current.reviewReason)
      ) {
        throw new Error('Pilot purchase closed during payment');
      }
      return null;
    }
    if (transitioned.count !== 1) {
      held = false;
      transitioned = await db.purchases.updateMany({
        where: {
          id: purchase.id,
          status: { in: [PURCHASE_STATUS.FAILED, PURCHASE_STATUS.EXPIRED] },
        },
        data: paidData,
      });
    }
    if (transitioned.count !== 1) return null;
    if (isEventTicket) {
      await confirmEventTicket(purchase.itemId, held, db);
    }
    if (purchase.seeReleaseId) {
      await recordPaidDrop(db, {
        releaseId: purchase.seeReleaseId,
        purchaseId: purchase.id,
        paymentIntentId: paidData.stripePaymentIntentId,
        paidAt: paidData.paidAt,
        amountMinor: amountCents,
        platformFeeMinor: decimalToCents(purchase.platformFee),
        currency: purchase.currency,
      });
      if (early) await recordRefund(db, purchase.id, early.refundedMinor);
      if (early?.isFull) {
        // Preserve both ledger facts without ever granting access, booking a sale,
        // crediting the artist or emitting a purchase notification.
        await db.drops.updateMany({
          where: { id: purchase.itemId, reservedCount: { gt: 0 } },
          data: { reservedCount: { decrement: 1 } },
        });
        return null;
      }
    }
    if (purchase.itemType === 'DROP') {
      if (!(await confirmDropUnit(purchase.itemId, held, db))) {
        if (held) throw new Error('Missing drop reservation during payment');
        // A late, non-pilot payment lost its unit to another checkout.
        // Keep its payment reference for review without granting access.
        await db.purchases.update({
          where: { id: purchase.id },
          data: { status: PURCHASE_STATUS.REVIEW, reviewReason: 'LATE_PAYMENT' },
        });
        return null;
      }
      await creditArtist(db);
    }
    return held;
  };

  const heldUnit =
    isEventTicket || purchase.itemType === 'DROP' || purchase.seeReleaseId
      ? await prisma.$transaction(tx => markPaid(tx))
      : await markPaid(prisma);
  if (heldUnit === null) {
    return;
  }

  if (purchase.itemType !== 'DROP') await creditArtist(prisma);

  await emitMarketingEvent({
    type: purchaseEventType(purchase.itemType),
    artistId: purchase.artistId,
    fanId: purchase.fanId,
    data: {
      purchaseId: purchase.id,
      itemType: purchase.itemType,
      itemId: purchase.itemId,
      title: purchase.title,
      amount: purchase.amount.toString(),
      currency: purchase.currency,
    },
  });
}

/** The marketing feed event for a paid purchase of this kind of item. */
export function purchaseEventType(itemType: string): MarketingEventType {
  if (itemType === 'DROP') return 'drop.purchased';
  if (itemType === 'LIVE_STREAM_TICKET' || itemType === EVENT_TICKET) return 'ticket.purchased';
  return 'purchase.completed';
}

async function endPendingPurchase(
  session: Stripe.Checkout.Session,
  status: typeof PURCHASE_STATUS.FAILED | typeof PURCHASE_STATUS.EXPIRED,
  connectedAccountId?: string | null
): Promise<void> {
  const purchase = await findPurchaseForSession(session, connectedAccountId);
  if (!purchase) return;

  if (purchase.itemType === EVENT_TICKET || purchase.itemType === 'DROP') {
    // Status and inventory change together, including when a late payment races expiry.
    await prisma.$transaction(async tx => {
      const ended = await tx.purchases.updateMany({
        where: { id: purchase.id, status: PURCHASE_STATUS.PENDING },
        data: { status },
      });
      if (ended.count === 1) {
        if (purchase.itemType === 'DROP') await releaseDropUnit(purchase.itemId, tx);
        else await releaseEventTicket(purchase.itemId, tx);
      }
    });
    return;
  }

  await prisma.purchases.updateMany({
    where: { id: purchase.id, status: PURCHASE_STATUS.PENDING },
    data: { status },
  });
}

/** checkout.session.async_payment_failed */
export async function handlePurchaseCheckoutFailed(
  session: Stripe.Checkout.Session,
  connectedAccountId?: string | null
): Promise<void> {
  await endPendingPurchase(session, PURCHASE_STATUS.FAILED, connectedAccountId);
}

/** checkout.session.expired */
export async function handlePurchaseCheckoutExpired(
  session: Stripe.Checkout.Session,
  connectedAccountId?: string | null
): Promise<void> {
  await endPendingPurchase(session, PURCHASE_STATUS.EXPIRED, connectedAccountId);
}

/** charge.refunded: a full refund takes the item back, and the platform fee follows the refund. */
export async function handlePurchaseChargeRefunded(
  charge: Stripe.Charge,
  connectedAccountId?: string | null
): Promise<void> {
  await applyChargeRefund(charge, connectedAccountId);
  // Access and records come first. If the fee can't be returned now, this throws and
  // Stripe's retry finds the records already settled and returns only the fee.
  if (charge.application_fee && (await isOurCharge(charge, connectedAccountId))) {
    await returnPlatformFee(charge);
  }
}

/** A single purchase of ours on this account, whether or not its checkout has arrived yet. */
async function isOurCharge(
  charge: Stripe.Charge,
  connectedAccountId?: string | null
): Promise<boolean> {
  const pi = charge.payment_intent;
  const paymentIntentId = typeof pi === 'string' ? pi : pi?.id;
  if (!paymentIntentId) return false;
  const purchase = await prisma.purchases.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
  });
  if (purchase) return belongsToAccount(purchase, connectedAccountId);
  if (!connectedAccountId) return false;
  // The refund came before its checkout. Memberships on the same account carry a platform
  // fee too, so only a checkout that names one of our purchases counts.
  const { data } = await stripe.checkout.sessions.list(
    { payment_intent: paymentIntentId, limit: 1 },
    { stripeAccount: connectedAccountId }
  );
  return Boolean(data[0] && (await findPurchaseForSession(data[0], connectedAccountId)));
}

async function applyChargeRefund(
  charge: Stripe.Charge,
  connectedAccountId?: string | null
): Promise<void> {
  const pi = charge.payment_intent;
  const piId = typeof pi === 'string' ? pi : pi?.id;
  if (!piId) return;

  const existing = await prisma.purchases.findUnique({ where: { stripePaymentIntentId: piId } });
  const found = existing ?? (connectedAccountId
    ? await prisma.$transaction(tx =>
        holdEarlyRefund(tx, { stripeAccountId: connectedAccountId, paymentIntentId: piId }, charge)
      )
    : null);
  if (!found || !belongsToAccount(found, connectedAccountId)) return;
  if (found.seeReleaseId) {
    // An order routed to review (for example PAYMENT_MISMATCH) may have charged a
    // different amount than the purchase, also after it moved on to REFUNDED; refunds
    // are checked against the actual charge. Paid orders never carry a reviewReason.
    checkRefundAmount(
      charge.amount_refunded,
      charge.refunded,
      found.reviewReason ? charge.amount : decimalToCents(found.amount)
    );
  }

  let purchase = found;
  if (found.status === PURCHASE_STATUS.REVIEW) {
    // Review orders never granted an entitlement or credited the artist. An admin may be
    // completing this one right now: wait for that, and treat it as paid if it went through.
    const completed = await prisma.$transaction(
      async tx => {
        await tx.$queryRaw`SELECT "id" FROM "purchases" WHERE "id" = ${found.id} FOR UPDATE`;
        const current = await tx.purchases.findUniqueOrThrow({ where: { id: found.id } });
        if (current.status !== PURCHASE_STATUS.REVIEW) return current;
        if (charge.refunded) {
          await tx.purchases.updateMany({
            where: { id: found.id, status: PURCHASE_STATUS.REVIEW },
            data: { status: PURCHASE_STATUS.REFUNDED, refundedAt: new Date() },
          });
        }
        return null;
      },
      { maxWait: 10_000, timeout: 40_000 }
    );
    if (!completed) return;
    purchase = completed;
  }
  if (!charge.refunded) {
    // Partial refunds retain the entitlement but reduce reportable principal.
    if (purchase.seeReleaseId && purchase.status === PURCHASE_STATUS.PAID) {
      await prisma.$transaction(tx => recordRefund(tx, purchase.id, charge.amount_refunded));
    }
    return;
  }

  const reverseArtistCredit = async (db: Prisma.TransactionClient) => {
    const artistEarnings =
      (decimalToCents(purchase.amount) - decimalToCents(purchase.platformFee)) / 100;

    // Match payment lock order when another order on this drop is settling.
    if (purchase.itemType === 'DROP') {
      await db.drops.updateMany({
        where: { id: purchase.itemId, soldCount: { gt: 0 } },
        data: { soldCount: { decrement: 1 } },
      });
    }
    if (purchase.sellerCompanyId) return; // Never credited to the artist.
    await db.artists.update({
      where: { userId: purchase.artistId },
      data: { totalEarnings: { decrement: artistEarnings } },
    });
  };

  const markRefunded = async (db: Prisma.TransactionClient | typeof prisma) => {
    const transitioned = await db.purchases.updateMany({
      where: { id: purchase.id, status: PURCHASE_STATUS.PAID },
      data: { status: PURCHASE_STATUS.REFUNDED, refundedAt: new Date() },
    });
    if (transitioned.count === 1 && purchase.itemType === EVENT_TICKET) {
      await refundEventTicket(purchase.itemId, db);
    }
    if (transitioned.count === 1 && purchase.itemType === 'DROP') {
      if (purchase.seeReleaseId) await recordRefund(db, purchase.id, charge.amount_refunded);
      await reverseArtistCredit(db);
    }
    return transitioned.count === 1;
  };
  // Commit inventory and purchase status together for drops and event tickets.
  const refunded =
    purchase.itemType === EVENT_TICKET || purchase.itemType === 'DROP'
      ? await prisma.$transaction(tx => markRefunded(tx))
      : await markRefunded(prisma);

  if (!refunded) return;

  if (purchase.itemType !== 'DROP') {
    await reverseArtistCredit(prisma);
    await emailCanceledTicketRefund(purchase);
  }
}
