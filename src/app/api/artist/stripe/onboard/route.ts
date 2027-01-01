import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { PayoutAccountError, startArtistPayouts } from '@/lib/payout-account';

// POST /api/artist/stripe/onboard - a Stripe page where the artist sets up or manages payouts
export async function POST(request: NextRequest) {
  return withApi(request, async req => {
    try {
      return NextResponse.json({ url: await startArtistPayouts(req.user.id) });
    } catch (error) {
      if (error instanceof PayoutAccountError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      console.error('Stripe onboarding error:', error);
      return NextResponse.json({ error: 'Failed to open Stripe. Try again' }, { status: 500 });
    }
  });
}
