import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { onArtistAccount } from '@/lib/artist-stripe-account';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';
import { generateInvoiceData } from '@/lib/billing';
import { randomUUID } from 'crypto';

export async function GET(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const url = new URL(request.url);
    const subscriptionId = url.searchParams.get('subscriptionId');
    const limit = parseInt(url.searchParams.get('limit') || '10');
    const startingAfter = url.searchParams.get('startingAfter');

    if (!subscriptionId) {
      return NextResponse.json({ error: 'Missing subscriptionId parameter' }, { status: 400 });
    }

    // Get subscription and verify ownership
    const subscription = await prisma.subscriptions.findUnique({
      where: {
        id: subscriptionId,
        OR: [{ fanId: session.user.id }, { artistId: session.user.id }],
      },
    });

    if (!subscription) {
      return NextResponse.json({ error: 'Subscription not found' }, { status: 404 });
    }

    // Get invoices from Stripe
    const account = await onArtistAccount(subscription.artistId);
    const stripeInvoices = await stripe.invoices.list(
      {
        subscription: subscription.stripeSubscriptionId,
        limit,
        ...(startingAfter ? { starting_after: startingAfter } : {}),
      },
      account
    );

    // Process invoices
    const invoices = [];
    for (const invoice of stripeInvoices.data) {
      try {
        const invoiceData = await generateInvoiceData(invoice.id, account);
        invoices.push(invoiceData);
      } catch (error) {
        console.error(`Error generating invoice data for ${invoice.id}:`, error);
        // Continue with other invoices
      }
    }

    return NextResponse.json({
      invoices,
      hasMore: stripeInvoices.has_more,
    });
  } catch (error) {
    console.error('Error retrieving invoices:', error);
    return NextResponse.json({ error: 'Failed to retrieve invoices' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const { stripeInvoiceId, subscriptionId } = body;

    if (!stripeInvoiceId) {
      return NextResponse.json({ error: 'Missing stripeInvoiceId parameter' }, { status: 400 });
    }
    // The membership says which artist's Stripe account the invoice is on.
    if (!subscriptionId) {
      return NextResponse.json({ error: 'Missing subscriptionId parameter' }, { status: 400 });
    }

    // Verify ownership
    const subscription = await prisma.subscriptions.findUnique({
      where: {
        id: subscriptionId,
        OR: [{ fanId: session.user.id }, { artistId: session.user.id }],
      },
    });

    if (!subscription) {
      return NextResponse.json({ error: 'Subscription not found' }, { status: 404 });
    }

    const account = await onArtistAccount(subscription.artistId);
    const stripeInvoice = await stripe.invoices.retrieve(stripeInvoiceId, account);
    if (stripeInvoice.subscription !== subscription.stripeSubscriptionId) {
      return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });
    }

    // Generate invoice data
    const invoiceData = await generateInvoiceData(stripeInvoiceId, account);

    // Store invoice in database
    const prorationAmount = invoiceData.items.some(item => item.description.includes('Proration'))
      ? invoiceData.items
          .filter(item => item.description.includes('Proration'))
          .reduce((sum, item) => sum + item.amount, 0)
      : null;

    const invoice = await prisma.$queryRaw`
      INSERT INTO "invoices" (
        "id", "subscriptionId", "stripeInvoiceId", "amount", "status", 
        "dueDate", "paidAt", "periodStart", "periodEnd", "prorationAmount", 
        "items", "createdAt", "updatedAt"
      ) 
      VALUES (
        ${`inv_${Date.now()}_${randomUUID().replace(/-/g, '').substring(0, 13)}`},
        ${subscription.id}, 
        ${stripeInvoiceId}, 
        ${invoiceData.amount}, 
        ${invoiceData.status.toUpperCase()}, 
        ${invoiceData.dueDate}, 
        ${invoiceData.paidAt || null}, 
        ${invoiceData.items[0]?.period.start || new Date()}, 
        ${invoiceData.items[0]?.period.end || new Date()}, 
        ${prorationAmount}, 
        ${JSON.stringify(invoiceData.items)},
        NOW(),
        NOW()
      )
      RETURNING "id"
    `;

    return NextResponse.json({
      message: 'Invoice stored successfully',
      invoice,
    });
  } catch (error) {
    console.error('Error storing invoice:', error);
    return NextResponse.json({ error: 'Failed to store invoice' }, { status: 500 });
  }
}
