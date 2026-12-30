import type { Metadata } from 'next';
import Link from 'next/link';
import { Artwork, Eyebrow, formatMoney, primaryButton } from '@/components/stage/primitives';
import { listArtists } from '@/lib/artist-directory';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Artists | DirectFanz',
  description: 'Find an artist and support them directly with a monthly membership.',
};

interface DiscoverPageProps {
  searchParams: Promise<{ q?: string | string[] }>;
}

// Every artist a fan can join, with a search by name or bio.
export default async function DiscoverPage({ searchParams }: DiscoverPageProps) {
  const { q } = await searchParams;
  const search = (typeof q === 'string' ? q : '').trim().slice(0, 100);
  const artists = await listArtists(search);

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-7xl px-4 pb-20 pt-12 sm:px-6 lg:px-8'>
        <Eyebrow>Artists</Eyebrow>
        <h1 className='mt-2 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          Find someone to back
        </h1>

        <form action='/discover' className='mt-8 flex max-w-xl gap-3' role='search'>
          <input
            type='search'
            name='q'
            defaultValue={search}
            maxLength={100}
            aria-label='Search artists'
            placeholder='Search by name'
            className='min-h-11 min-w-0 flex-1 rounded-control border border-stage-line-strong bg-stage-surface px-4 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none'
          />
          <button type='submit' className={primaryButton}>
            Search
          </button>
        </form>

        {artists.length === 0 ? (
          <p className='mt-12 text-stage-muted'>
            {search ? (
              <>
                No artists match “{search}”.{' '}
                <Link href='/discover' className='font-semibold text-stage-pulse hover:underline'>
                  See everyone
                </Link>
              </>
            ) : (
              'No artists are taking members yet.'
            )}
          </p>
        ) : (
          <ul className='mt-12 grid grid-cols-2 gap-x-5 gap-y-10 sm:grid-cols-3 lg:grid-cols-4'>
            {artists.map(artist => (
              <li key={artist.id}>
                <Link href={`/membership/${artist.id}`} className='group block'>
                  <div className='aspect-square overflow-hidden rounded-media border border-stage-line transition-colors duration-300 ease-stage group-hover:border-stage-line-strong'>
                    <Artwork
                      src={artist.avatar}
                      name={artist.displayName}
                      rounded='rounded-none'
                      className='transition-transform duration-500 ease-stage group-hover:scale-[1.03] motion-reduce:transform-none'
                    />
                  </div>
                  <h2 className='mt-3 font-semibold text-stage-text'>{artist.displayName}</h2>
                  {artist.bio && (
                    <p className='mt-1 line-clamp-2 text-sm text-stage-muted'>{artist.bio}</p>
                  )}
                  <p className='stage-figures mt-1 text-sm text-stage-subtle'>
                    From {formatMoney(artist.fromPrice)} a month
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
