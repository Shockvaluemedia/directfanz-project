import { NextRequest, NextResponse } from 'next/server';
import { headers } from 'next/headers';
import { PLATFORM_FEE_RATE } from '@/lib/stripe';
import { prisma } from '@/lib/prisma';
import { sendEmail } from '@/lib/notifications';
import {
  claimWebhookEvent,
  markWebhookEventFailed,
  markWebhookEventProcessed,
} from '@/lib/stripe-webhook-idempotency';
import {
  handlePurchaseChargeRefunded,
  handlePurchaseCheckoutExpired,
  handlePurchaseCheckoutFailed,
  handlePurchaseCheckoutPaid,
  isPurchaseCheckoutSession,
} from '@/lib/purchases';
import { emitMarketingEvent } from '@/lib/marketing-events';
import { isStripeWebhookConfigured, verifyStripeWebhook } from '@/lib/stripe-webhook-verify';
import Stripe from 'stripe';
import crypto from 'crypto';

/**
 * Stripe webhook endpoint for both the platform endpoint
 * (STRIPE_WEBHOOK_SECRET) and the Connect endpoint
 * (STRIPE_CONNECT_WEBHOOK_SECRET). Payments are direct charges on the
 * artist's connected account, so checkout, charge, invoice and subscription
 * events reach us from the Connect endpoint with `event.account` set; every
 * handler then checks the record belongs to that connected account.
 */
export async function POST(request: NextRequest) {
  if (!isStripeWebhookConfigured()) {
    return NextResponse.json({ error: 'Stripe webhook not configured' }, { status: 500 });
  }

  try {
    const body = await request.text();
    const headersList = await headers();
    const signature = headersList.get('stripe-signature');

    if (!signature) {
      return NextResponse.json({ error: 'Missing stripe-signature header' }, { status: 400 });
    }

    const verified = verifyStripeWebhook(body, signature);
    if (!verified) {
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const { event, source } = verified;
    const connectedAccountId = event.account ?? null;

    if (source === 'connect' && !connectedAccountId) {
      // A Connect endpoint only ever sends connected-account events.
      return NextResponse.json({ error: 'Connect event without an account' }, { status: 400 });
    }

    // Never apply the same Stripe event twice (Stripe delivers at least once).
    const claim = await claimWebhookEvent(event.id, event.type);

    if (claim === 'duplicate') {
      return NextResponse.json({ received: true, duplicate: true });
    }

    if (claim === 'in_progress') {
      // Another delivery of this event is being handled right now. A non-2xx
      // makes Stripe retry later, by which time it is PROCESSED or FAILED.
      return NextResponse.json({ error: 'Event is already being processed' }, { status: 409 });
    }

    try {
      await dispatchEvent(event, connectedAccountId);
    } catch (error) {
      await markWebhookEventFailed(event.id, error).catch(markError =>
        console.error('Failed to record webhook failure:', markError)
      );
      throw error;
    }

    await markWebhookEventProcessed(event.id);

    return NextResponse.json({ received: true });
  } catch (error) {
    // Returning 500 tells Stripe to retry delivery so a transient failure does
    // not leave a paying customer without access.
    console.error('Stripe webhook handler failed:', error);
    return NextResponse.json({ error: 'Webhook handler failed' }, { status: 500 });
  }
}

/** When Stripe created the event, not when this process handled the delivery. */
function stripeEventTime(event: Stripe.Event): Date {
  if (!Number.isInteger(event.created) || event.created <= 0) {
    throw new Error('Stripe event is missing its created timestamp');
  }
  return new Date(event.created * 1000);
}

async function dispatchEvent(event: Stripe.Event, connectedAccountId: string | null) {
  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (isPurchaseCheckoutSession(session)) {
        await handlePurchaseCheckoutPaid(session, connectedAccountId, stripeEventTime(event));
      } else if (session.mode !== 'payment') {
        // Subscription checkout. A payment-mode session that isn't one of our
        // purchases must never create a subscription.
        await handleCheckoutSessionCompleted(session, connectedAccountId);
      }
      break;
    }

    case 'checkout.session.async_payment_succeeded': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (isPurchaseCheckoutSession(session)) {
        await handlePurchaseCheckoutPaid(session, connectedAccountId, stripeEventTime(event));
      }
      break;
    }

    case 'checkout.session.async_payment_failed': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (isPurchaseCheckoutSession(session)) {
        await handlePurchaseCheckoutFailed(session, connectedAccountId);
      }
      break;
    }

    case 'checkout.session.expired': {
      const session = event.data.object as Stripe.Checkout.Session;
      if (isPurchaseCheckoutSession(session)) {
        await handlePurchaseCheckoutExpired(session, connectedAccountId);
      }
      break;
    }

    case 'charge.refunded':
      await handlePurchaseChargeRefunded(event.data.object as Stripe.Charge, connectedAccountId);
      break;

    case 'account.updated':
      await handleConnectedAccountUpdated(event.data.object as Stripe.Account, connectedAccountId);
      break;

    case 'account.application.deauthorized':
      if (connectedAccountId) {
        await handleConnectedAccountDeauthorized(connectedAccountId);
      }
      break;

    case 'invoice.payment_succeeded':
      await handleInvoicePaymentSucceeded(event.data.object as Stripe.Invoice, connectedAccountId);
      break;

    case 'invoice.payment_failed':
      await handleInvoicePaymentFailed(event.data.object as Stripe.Invoice, connectedAccountId);
      break;

    case 'customer.subscription.updated':
      await handleSubscriptionUpdated(event.data.object as Stripe.Subscription, connectedAccountId);
      break;

    case 'customer.subscription.deleted':
      await handleSubscriptionDeleted(event.data.object as Stripe.Subscription, connectedAccountId);
      break;

    default:
      break;
  }
}

/**
 * account.updated on a connected account: keep the seller's "can take
 * payments" flag in step with Stripe, so checkout opens as soon as onboarding
 * finishes and closes if Stripe disables charges.
 */
async function handleConnectedAccountUpdated(
  account: Stripe.Account,
  connectedAccountId: string | null
) {
  const accountId = connectedAccountId ?? account.id;
  if (!accountId || account.id !== accountId) {
    console.error('account.updated for an account other than the one that sent it; ignoring');
    return;
  }
  const onboarded = Boolean(account.details_submitted && account.charges_enabled);
  const change = {
    where: { stripeAccountId: accountId, isStripeOnboarded: !onboarded },
    data: { isStripeOnboarded: onboarded },
  };
  await prisma.artists.updateMany(change);
  await prisma.companies.updateMany(change);
}

/** The artist or company disconnected their account from the platform: stop selling. */
async function handleConnectedAccountDeauthorized(connectedAccountId: string) {
  const change = {
    where: { stripeAccountId: connectedAccountId },
    data: { isStripeOnboarded: false },
  };
  await prisma.artists.updateMany(change);
  await prisma.companies.updateMany(change);
}

async function handleCheckoutSessionCompleted(
  session: Stripe.Checkout.Session,
  connectedAccountId: string | null
) {
  try {
    if (!session.metadata) {
      return;
    }

    const { fanId, artistId, tierId, amount } = session.metadata;

    if (connectedAccountId) {
      // The session ran on a connected account: it must be that artist's.
      const artist = await prisma.artists.findUnique({
        where: { userId: artistId },
        select: { stripeAccountId: true },
      });
      if (!artist || artist.stripeAccountId !== connectedAccountId) {
        console.error(
          `Subscription checkout ${session.id} came from an account that is not artist ${artistId}'s; ignoring`
        );
        return;
      }
    }
    const subscriptionId = session.subscription as string;

    // A fan may re-subscribe to a tier they previously cancelled. The
    // subscriptions table has a unique (fanId, tierId) constraint, so a blind
    // create would throw and (previously) be silently swallowed — leaving the
    // customer charged with no access. Reactivate the existing row instead.
    const existing = await prisma.subscriptions.findUnique({
      where: { fanId_tierId: { fanId, tierId } },
    });

    // Count a subscriber when there is no row yet, or the existing row was not
    // already ACTIVE (a cancelled sub being reactivated). This keeps
    // subscriberCount/totalSubscribers correct across the
    // subscribe -> cancel -> resubscribe lifecycle, since deletion decrements them.
    const isNewActiveSubscriber = !existing || existing.status !== 'ACTIVE';

    if (existing) {
      await prisma.subscriptions.update({
        where: { id: existing.id },
        data: {
          stripeSubscriptionId: subscriptionId,
          amount: parseFloat(amount),
          status: 'ACTIVE',
          currentPeriodStart: new Date(),
          currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          cancelAt: null,
          updatedAt: new Date(),
        },
      });
    } else {
      await prisma.subscriptions.create({
        data: {
          id: crypto.randomUUID(),
          fanId,
          artistId,
          tierId,
          stripeSubscriptionId: subscriptionId,
          amount: parseFloat(amount),
          status: 'ACTIVE',
          currentPeriodStart: new Date(),
          currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days from now
          updatedAt: new Date(),
        },
      });
    }

    if (isNewActiveSubscriber) {
      // Update tier subscriber count
      await prisma.tiers.update({
        where: { id: tierId },
        data: {
          subscriberCount: {
            increment: 1,
          },
        },
      });

      // Update artist total subscribers
      await prisma.artists.update({
        where: { userId: artistId },
        data: {
          totalSubscribers: {
            increment: 1,
          },
        },
      });
    }

    if (isNewActiveSubscriber) {
      await emitMarketingEvent({
        type: 'membership.started',
        artistId,
        fanId,
        data: { tierId, amount, subscriptionId },
      });
    }

    // Send welcome notification to fan
    const [fan, artist, tier] = await Promise.all([
      prisma.users.findUnique({ where: { id: fanId } }),
      prisma.users.findUnique({ where: { id: artistId } }),
      prisma.tiers.findUnique({ where: { id: tierId } }),
    ]);

    if (fan?.email && artist && tier) {
      await sendEmail({
        to: fan.email,
        subject: `Welcome to ${artist.displayName}'s ${tier.name} Tier!`,
        html: `
          <h1>Thank you for subscribing!</h1>
          <p>You are now subscribed to ${artist.displayName}'s ${tier.name} tier.</p>
          <p>You now have access to exclusive content from ${artist.displayName}.</p>
          <p><a href="${process.env.NEXT_PUBLIC_APP_URL}/artist/${artistId}">Visit ${artist.displayName}'s page</a></p>
        `,
        text: `Thank you for subscribing!\n\nYou are now subscribed to ${artist.displayName}'s ${tier.name} tier.\n\nYou now have access to exclusive content from ${artist.displayName}.\n\nVisit ${artist.displayName}'s page: ${process.env.NEXT_PUBLIC_APP_URL}/artist/${artistId}`,
      });
    }
  } catch (error) {
    // Re-throw so POST returns a non-2xx and Stripe retries the delivery.
    console.error('checkout.session.completed handler failed:', error);
    throw error;
  }
}

/** False when the event came from a connected account that isn't the membership's artist's. */
async function isFromArtist(artistId: string, connectedAccountId: string | null) {
  if (!connectedAccountId) return true;
  const artist = await prisma.artists.findUnique({
    where: { userId: artistId },
    select: { stripeAccountId: true },
  });
  if (artist?.stripeAccountId === connectedAccountId) return true;
  console.error(`Membership event from an account that is not artist ${artistId}'s; ignoring`);
  return false;
}

/**
 * The time an invoice pays for. The invoice's own period_start and period_end look back at the
 * time before it, so on a first invoice they are both the moment it was made.
 */
function paidPeriod(invoice: Stripe.Invoice): { start: Date; end: Date } | null {
  const lines = (invoice.lines?.data ?? []).filter(
    line => line.type === 'subscription' && !line.proration && line.period
  );
  if (lines.length === 0) return null;
  return {
    start: new Date(Math.min(...lines.map(line => line.period.start)) * 1000),
    end: new Date(Math.max(...lines.map(line => line.period.end)) * 1000),
  };
}

async function recordPaidInvoice(invoice: Stripe.Invoice, subscriptionId: string) {
  const now = new Date();
  const paidAtSeconds = invoice.status_transitions?.paid_at;
  const paidAt = paidAtSeconds ? new Date(paidAtSeconds * 1000) : now;
  const amount = invoice.amount_paid / 100;
  const items = (invoice.lines?.data ?? []).map(line => ({
    description: line.description ?? null,
    amount: line.amount / 100,
  }));
  const period = paidPeriod(invoice);
  await prisma.invoices.upsert({
    where: { stripeInvoiceId: invoice.id },
    create: {
      id: crypto.randomUUID(),
      subscriptionId,
      stripeInvoiceId: invoice.id,
      amount,
      status: 'PAID',
      dueDate: invoice.due_date ? new Date(invoice.due_date * 1000) : paidAt,
      paidAt,
      periodStart: period?.start ?? new Date(invoice.period_start * 1000),
      periodEnd: period?.end ?? new Date(invoice.period_end * 1000),
      items,
      updatedAt: now,
    },
    update: { amount, status: 'PAID', paidAt, updatedAt: now },
  });
}

async function handleInvoicePaymentSucceeded(
  invoice: Stripe.Invoice,
  connectedAccountId: string | null
) {
  try {
    const subscriptionId = invoice.subscription as string;

    if (!subscriptionId) {
      return;
    }

    // Update subscription status and period
    const subscription = await prisma.subscriptions.findUnique({
      where: { stripeSubscriptionId: subscriptionId },
    });

    if (!subscription && connectedAccountId && invoice.billing_reason === 'subscription_create') {
      // The checkout event that creates the membership hasn't arrived. Fail, so Stripe sends
      // this again and the first payment is counted.
      throw new Error(`No membership yet for first invoice ${invoice.id}`);
    }

    if (subscription && (await isFromArtist(subscription.artistId, connectedAccountId))) {
      // Events can arrive late or out of order. An invoice for a time that was over before the
      // current one began is old news, and a membership that has ended is never reopened. The
      // first invoice does replace the 30 days that checkout guessed.
      const period = paidPeriod(invoice);
      await prisma.subscriptions.update({
        where: { id: subscription.id },
        data: {
          ...(subscription.status === 'CANCELED' ? {} : { status: 'ACTIVE' }),
          ...(period && period.end > subscription.currentPeriodStart
            ? { currentPeriodStart: period.start, currentPeriodEnd: period.end }
            : {}),
          updatedAt: new Date(),
        },
      });

      // Record the paid invoice so revenue reports (src/lib/audience-analytics.ts)
      // see subscription payments. Upsert on the Stripe invoice id keeps it
      // idempotent, and it runs before the earnings increment so a failure here
      // retries the event without double-counting earnings.
      await recordPaidInvoice(invoice, subscription.id);

      // Update artist earnings
      const amount = invoice.amount_paid / 100; // Convert from cents
      // The fee Stripe took. A subscription keeps the rate it was started with, which can
      // differ from the artist's plan today.
      const platformFee =
        invoice.application_fee_amount != null
          ? invoice.application_fee_amount / 100
          : amount * PLATFORM_FEE_RATE;
      const artistEarnings = amount - platformFee;

      await prisma.artists.update({
        where: { userId: subscription.artistId },
        data: {
          totalEarnings: {
            increment: artistEarnings,
          },
        },
      });
    }
  } catch (error) {
    console.error('invoice.payment_succeeded handler failed:', error);
    throw error;
  }
}

async function handleInvoicePaymentFailed(
  invoice: Stripe.Invoice,
  connectedAccountId: string | null
) {
  try {
    const subscriptionId = invoice.subscription as string;

    if (!subscriptionId) {
      return;
    }

    // Update subscription status to past due
    const subscription = await prisma.subscriptions.findUnique({
      where: { stripeSubscriptionId: subscriptionId },
      include: {
        users: true,
        tiers: {
          include: {
            users: true,
          },
        },
      },
    });

    if (subscription && (await isFromArtist(subscription.artistId, connectedAccountId))) {
      await prisma.subscriptions.update({
        where: { id: subscription.id },
        data: { status: 'PAST_DUE', updatedAt: new Date() },
      });

      // Create a payment failure record for tracking
      await prisma.payment_failures.create({
        data: {
          id: crypto.randomUUID(),
          subscriptionId: subscription.id,
          stripeInvoiceId: invoice.id,
          amount: invoice.amount_due / 100,
          attemptCount: invoice.attempt_count || 1,
          nextRetryAt: invoice.next_payment_attempt
            ? new Date(invoice.next_payment_attempt * 1000)
            : null,
          failureReason: invoice.last_finalization_error?.message || 'Payment failed',
          updatedAt: new Date(),
        },
      });

      // Send notification email to fan about payment failure. Guard the fan
      // relation: the status update and failure record above are the critical
      // work, and a missing relation must not fail the whole webhook.
      if (subscription.users?.email) {
        await sendEmail({
          to: subscription.users.email,
          subject: `Payment Failed for ${subscription.tiers.users?.displayName || 'Artist'} Subscription`,
          html: `
            <h1>Payment Failed</h1>
            <p>We were unable to process your payment for your subscription to ${subscription.tiers.name}.</p>
            <p>This was attempt ${invoice.attempt_count} of 3. ${
              invoice.next_payment_attempt
                ? `We'll try again on ${new Date(invoice.next_payment_attempt * 1000).toLocaleDateString()}.`
                : 'Please update your payment method to continue your subscription.'
            }</p>
            <p><a href="${process.env.NEXT_PUBLIC_APP_URL}/dashboard/fan/subscriptions">Manage your subscriptions</a></p>
          `,
          text:
            `Payment Failed for ${subscription.tiers.users?.displayName || 'Artist'} Subscription\n\n` +
            `We were unable to process your payment for your subscription to ${subscription.tiers.name}.\n\n` +
            `This was attempt ${invoice.attempt_count} of 3. ${
              invoice.next_payment_attempt
                ? `We'll try again on ${new Date(invoice.next_payment_attempt * 1000).toLocaleDateString()}.`
                : 'Please update your payment method to continue your subscription.'
            }\n\n` +
            `Manage your subscriptions: ${process.env.NEXT_PUBLIC_APP_URL}/dashboard/fan/subscriptions`,
        });
      }
    }
  } catch (error) {
    console.error('invoice.payment_failed handler failed:', error);
    throw error;
  }
}

async function handleSubscriptionUpdated(
  subscription: Stripe.Subscription,
  connectedAccountId: string | null
) {
  try {
    const subscriptionRecord = await prisma.subscriptions.findUnique({
      where: { stripeSubscriptionId: subscription.id },
    });

    if (
      subscriptionRecord &&
      (await isFromArtist(subscriptionRecord.artistId, connectedAccountId))
    ) {
      await prisma.subscriptions.update({
        where: { id: subscriptionRecord.id },
        data: {
          status: subscription.status.toUpperCase() as any,
          currentPeriodStart: new Date(subscription.current_period_start * 1000),
          currentPeriodEnd: new Date(subscription.current_period_end * 1000),
          cancelAt: subscription.cancel_at ? new Date(subscription.cancel_at * 1000) : null,
          updatedAt: new Date(),
        },
      });
    }
  } catch (error) {
    console.error('customer.subscription.updated handler failed:', error);
    throw error;
  }
}

async function handleSubscriptionDeleted(
  subscription: Stripe.Subscription,
  connectedAccountId: string | null
) {
  try {
    const subscriptionRecord = await prisma.subscriptions.findUnique({
      where: { stripeSubscriptionId: subscription.id },
    });

    if (
      subscriptionRecord &&
      (await isFromArtist(subscriptionRecord.artistId, connectedAccountId))
    ) {
      // Update subscription status
      await prisma.subscriptions.update({
        where: { id: subscriptionRecord.id },
        data: { status: 'CANCELED', updatedAt: new Date() },
      });

      // Decrement tier subscriber count
      await prisma.tiers.update({
        where: { id: subscriptionRecord.tierId },
        data: {
          subscriberCount: {
            decrement: 1,
          },
        },
      });

      // Decrement artist total subscribers
      await prisma.artists.update({
        where: { userId: subscriptionRecord.artistId },
        data: {
          totalSubscribers: {
            decrement: 1,
          },
        },
      });

      if (subscriptionRecord.status !== 'CANCELED') {
        await emitMarketingEvent({
          type: 'membership.cancelled',
          artistId: subscriptionRecord.artistId,
          fanId: subscriptionRecord.fanId,
          data: { tierId: subscriptionRecord.tierId, subscriptionId: subscription.id },
        });
      }
    }
  } catch (error) {
    console.error('customer.subscription.deleted handler failed:', error);
    throw error;
  }
}
