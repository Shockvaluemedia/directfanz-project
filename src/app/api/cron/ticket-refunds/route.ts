import { NextRequest, NextResponse } from 'next/server';
import { checkCronAuth } from '@/lib/cron-auth';
import { refundCanceledTickets } from '@/lib/canceled-tickets';

// Refunds tickets of canceled shows and parties that weren't refunded when they were
// canceled. Meant to be called every 15 minutes or so with
// `Authorization: Bearer <CRON_SECRET>`. Switched off (404) until CRON_SECRET is set.

export const dynamic = 'force-dynamic';

async function run(request: NextRequest) {
  const auth = checkCronAuth(request.headers.get('authorization'));
  if (auth === 'off') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  if (auth === 'unauthorized') {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    return NextResponse.json(await refundCanceledTickets());
  } catch (error) {
    console.error('Ticket refund run failed:', error);
    return NextResponse.json({ error: 'Ticket refund run failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
