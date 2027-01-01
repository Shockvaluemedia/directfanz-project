import { NextRequest, NextResponse } from 'next/server';
import { withApi } from '@/lib/api-auth';
import { PayoutAccountError, startCompanyPayouts } from '@/lib/payout-account';

// POST /api/companies/:id/payouts - a Stripe page where an owner sets up the company's payouts
export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  return withApi(request, async req => {
    try {
      return NextResponse.json({ url: await startCompanyPayouts(req.user.id, id) });
    } catch (error) {
      if (error instanceof PayoutAccountError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      console.error('Company payout setup error:', error);
      return NextResponse.json({ error: 'Failed to open Stripe. Try again' }, { status: 500 });
    }
  });
}
