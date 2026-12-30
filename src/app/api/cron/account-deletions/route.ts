import { NextRequest, NextResponse } from 'next/server';
import { runAccountDeletions } from '@/lib/account-deletion';
import { checkCronAuth } from '@/lib/cron-auth';

// Deletes accounts whose owners asked for it 30 days ago. Meant to be called every
// hour with `Authorization: Bearer <CRON_SECRET>`. Switched off (404) until
// CRON_SECRET is set.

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
    return NextResponse.json(await runAccountDeletions());
  } catch (error) {
    console.error('Account deletion run failed:', error);
    return NextResponse.json({ error: 'Deletion run failed' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
