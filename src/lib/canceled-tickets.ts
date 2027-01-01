import { escapeHtml } from '@/lib/email';
import { EVENT_STATUS, EVENT_TICKET } from '@/lib/events';
import { sendEmail } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

/**
 * Everyone who paid for a show or party that is canceled gets all their money back.
 *
 * It runs right after the artist cancels, and on a schedule for whatever that missed: a
 * refund Stripe couldn't make then, or a payment that went through after the cancellation.
 * The ticket only becomes REFUNDED when Stripe confirms with charge.refunded.
 */

const PARTY_TICKET = 'LIVE_STREAM_TICKET';
const BATCH = 500;
const AT_ONCE = 5;

/** A party that started did happen, even if it was marked canceled later. */
const canceledParty = { status: 'CANCELLED', startedAt: null };
const canceledShow = { status: EVENT_STATUS.CANCELED };

export interface TicketRefundResult {
  refunded: number;
  failed: number;
}

/** Refunds the tickets of one canceled show or party, or of all of them. */
export async function refundCanceledTickets(itemId?: string): Promise<TicketRefundResult> {
  const only = itemId ? { id: itemId } : {};
  const [shows, parties] = await Promise.all([
    prisma.events.findMany({ where: { ...only, ...canceledShow }, select: { id: true } }),
    prisma.live_streams.findMany({ where: { ...only, ...canceledParty }, select: { id: true } }),
  ]);
  const result: TicketRefundResult = { refunded: 0, failed: 0 };
  if (shows.length === 0 && parties.length === 0) return result;

  let after: string | undefined;
  for (;;) {
    const tickets = await prisma.purchases.findMany({
      where: {
        status: 'PAID',
        stripePaymentIntentId: { not: null },
        OR: [
          { itemType: EVENT_TICKET, itemId: { in: shows.map(show => show.id) } },
          { itemType: PARTY_TICKET, itemId: { in: parties.map(party => party.id) } },
        ],
        ...(after ? { id: { gt: after } } : {}),
      },
      select: { id: true, stripePaymentIntentId: true, stripeAccountId: true, platformFee: true },
      orderBy: { id: 'asc' },
      take: BATCH,
    });
    for (let i = 0; i < tickets.length; i += AT_ONCE) {
      const done = await Promise.all(tickets.slice(i, i + AT_ONCE).map(refundTicket));
      for (const ok of done) result[ok ? 'refunded' : 'failed'] += 1;
    }
    if (tickets.length < BATCH) return result;
    after = tickets[tickets.length - 1].id;
  }
}

async function refundTicket(ticket: {
  id: string;
  stripePaymentIntentId: string | null;
  stripeAccountId: string;
  platformFee: { toString(): string };
}): Promise<boolean> {
  try {
    await stripe.refunds.create(
      {
        payment_intent: ticket.stripePaymentIntentId!,
        // Stripe refuses this flag on a payment that carried no fee.
        ...(Number(ticket.platformFee) > 0 ? { refund_application_fee: true } : {}),
        metadata: { purchaseId: ticket.id, reason: 'canceled_by_artist' },
      },
      {
        stripeAccount: ticket.stripeAccountId,
        idempotencyKey: `canceled-ticket-refund-${ticket.id}`,
      }
    );
    return true;
  } catch (error) {
    // Refunded already, and its confirmation is on the way.
    if ((error as { code?: string }).code === 'charge_already_refunded') return true;
    console.error(`Could not refund ticket ${ticket.id} of something canceled:`, error);
    return false;
  }
}

/** Tells the buyer, once Stripe has confirmed the refund. Never stops the refund itself. */
export async function emailCanceledTicketRefund(purchase: {
  fanId: string;
  itemType: string;
  itemId: string;
  title: string;
  amount: { toString(): string };
}): Promise<void> {
  try {
    const where = { id: purchase.itemId };
    const canceled =
      purchase.itemType === EVENT_TICKET
        ? await prisma.events.findFirst({ where: { ...where, ...canceledShow } })
        : purchase.itemType === PARTY_TICKET
          ? await prisma.live_streams.findFirst({ where: { ...where, ...canceledParty } })
          : null;
    if (!canceled) return;
    const fan = await prisma.users.findUnique({
      where: { id: purchase.fanId },
      select: { email: true },
    });
    if (!fan?.email) return;
    const amount = `$${Number(purchase.amount.toString()).toFixed(2)}`;
    const lines = [
      `${purchase.title} was canceled, so your ticket is no longer valid.`,
      `We refunded the full ${amount} to the card you paid with. Your bank can take 5 to 10 days to show it.`,
    ];
    await sendEmail({
      to: fan.email,
      subject: `Canceled and refunded: ${purchase.title}`,
      text: lines.join('\n\n'),
      html: lines.map(line => `<p>${escapeHtml(line)}</p>`).join(''),
    });
  } catch (error) {
    console.error('Could not email a buyer about a canceled ticket:', error);
  }
}
