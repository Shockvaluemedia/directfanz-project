import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { onArtistAccount } from '@/lib/artist-stripe-account';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

// POST /api/fan/subscriptions/:id/resume - keep a membership that was set to end
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  return withApi(request, async req => {
    try {
      const subscription = await prisma.subscriptions.findUnique({
        where: { id, fanId: req.user.id },
      });
      if (!subscription) {
        return NextResponse.json({ error: 'Membership not found' }, { status: 404 });
      }
      if (
        subscription.status !== 'ACTIVE' ||
        !subscription.cancelAt ||
        subscription.cancelAt <= new Date()
      ) {
        return NextResponse.json({ error: 'This membership is not set to end' }, { status: 400 });
      }

      if (!subscription.stripeSubscriptionId.startsWith('sim_')) {
        await stripe.subscriptions.update(
          subscription.stripeSubscriptionId,
          { cancel_at_period_end: false },
          await onArtistAccount(subscription.artistId)
        );
      }
      await prisma.subscriptions.update({
        where: { id: subscription.id },
        data: { cancelAt: null, updatedAt: new Date() },
      });
      return NextResponse.json({ message: 'Your membership renews again' });
    } catch (error) {
      console.error('Resume membership error:', error);
      return NextResponse.json({ error: 'That did not work. Please try again.' }, { status: 500 });
    }
  });
}
