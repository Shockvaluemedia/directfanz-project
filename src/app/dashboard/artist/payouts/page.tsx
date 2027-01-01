import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { PayoutSetup } from '@/components/stage/payout-setup';
import { Eyebrow } from '@/components/stage/primitives';
import { authOptions } from '@/lib/auth';
import { getArtistPayoutState } from '@/lib/payout-account';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Payouts | DirectFanz' };

export default async function ArtistPayoutsPage({
  searchParams,
}: {
  searchParams: Promise<{ setup?: string | string[] }>;
}) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/payouts');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');
  const [state, { setup }] = await Promise.all([
    getArtistPayoutState(session.user.id),
    searchParams,
  ]);

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-10 sm:px-6'>
        <Eyebrow>Artist dashboard</Eyebrow>
        <h1 className='mt-2 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          Payouts
        </h1>
        <p className='mt-4 max-w-xl text-stage-muted'>
          Fans pay you directly through Stripe, our payment provider. Stripe keeps your ID and bank
          details, so DirectFanz never sees them.
        </p>
        <section
          aria-label='Your payout account'
          className='mt-10 rounded-media border border-stage-line bg-stage-surface p-6 sm:p-8'
        >
          <PayoutSetup
            state={state}
            startUrl='/api/artist/stripe/onboard'
            linkExpired={setup === 'expired'}
          />
        </section>
        <p className='mt-6 text-sm text-stage-muted'>
          DirectFanz&apos;s share and Stripe&apos;s card fee come off each sale before it reaches
          you.{' '}
          <Link href='/pricing' className='text-stage-text underline'>
            See what we keep
          </Link>
        </p>
      </div>
    </div>
  );
}
