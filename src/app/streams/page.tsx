import type { Metadata } from 'next';
import Link from 'next/link';
import { PartyCard } from '@/components/stage/cards';
import { Eyebrow } from '@/components/stage/primitives';
import { listAllUpcomingParties } from '@/lib/parties';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Listening parties | DirectFanz',
  description: 'New music and film, premiered live by the artist.',
};

// Every listening party that is live or coming up.
export default async function StreamsPage() {
  const parties = await listAllUpcomingParties();
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-12 sm:px-6 lg:px-8'>
        <Eyebrow>Listening parties and premieres</Eyebrow>
        <h1 className='mt-2 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          Hear it first, together
        </h1>
        {parties.length === 0 ? (
          <p className='mt-10 text-stage-muted'>
            Nothing is scheduled right now.{' '}
            <Link href='/community' className='font-semibold text-stage-pulse hover:underline'>
              See what is out
            </Link>
          </p>
        ) : (
          <ul className='mt-10 space-y-3'>
            {parties.map(party => (
              <li key={party.id}>
                <PartyCard party={party} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
