import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import clsx from 'clsx';
import { ContentGrid } from '@/components/stage/content-grid';
import { primaryButton, secondaryButton, fieldClass, smallButton } from '@/components/stage/primitives';
import { authOptions } from '@/lib/auth';
import {
  CONTENT_TYPES,
  FEED_PAGE_SIZE,
  getFeed,
  type FeedQuery,
  type FeedTab,
} from '@/lib/content-listing';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Feed | DirectFanz' };

const TABS: Array<{ value: FeedTab; label: string }> = [
  { value: 'members', label: 'From your artists' },
  { value: 'new', label: 'New for everyone' },
];
const TYPE_LABELS = { AUDIO: 'Audio', VIDEO: 'Video', IMAGE: 'Photos', DOCUMENT: 'Files' };

type Params = Record<string, string | string[] | undefined>;

function readQuery(params: Params): FeedQuery {
  const text = (key: string) => {
    const value = params[key];
    return typeof value === 'string' ? value : '';
  };
  return {
    tab: text('tab') === 'new' ? 'new' : 'members',
    type: CONTENT_TYPES.find(type => type === text('type')) ?? null,
    search: text('q').trim().slice(0, 100),
    page: Math.min(Math.max(Number.parseInt(text('page'), 10) || 1, 1), 1000),
  };
}

function feedHref(query: FeedQuery): string {
  const params = new URLSearchParams();
  if (query.tab !== 'members') params.set('tab', query.tab);
  if (query.type) params.set('type', query.type);
  if (query.search) params.set('q', query.search);
  if (query.page > 1) params.set('page', String(query.page));
  const text = params.toString();
  return text ? `/feed?${text}` : '/feed';
}

// What a fan can play now: uploads from artists they support, and public ones
// from everyone.
export default async function FeedPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/feed');
  if (session.user.role !== 'FAN') redirect('/dashboard');

  const query = readQuery(await searchParams);
  const { items, total, memberships } = await getFeed(session.user.id, query);
  const pages = Math.max(1, Math.ceil(total / FEED_PAGE_SIZE));
  const filtered = Boolean(query.type || query.search);

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/fan' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to your library
        </Link>
        <h1 className='mt-4 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>Feed</h1>

        <nav aria-label='Feed' className='mt-8 flex gap-6 border-b border-stage-line'>
          {TABS.map(tab => (
            <Link
              key={tab.value}
              href={feedHref({ ...query, tab: tab.value, page: 1 })}
              aria-current={query.tab === tab.value ? 'page' : undefined}
              className={clsx(
                '-mb-px inline-flex min-h-11 items-center border-b-2 text-sm font-semibold',
                query.tab === tab.value
                  ? 'border-stage-pulse text-stage-text'
                  : 'border-transparent text-stage-muted hover:text-stage-text'
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>

        <form action='/feed' role='search' className='mt-6 flex flex-wrap items-end gap-3'>
          {query.tab !== 'members' && <input type='hidden' name='tab' value={query.tab} />}
          <input
            type='search'
            name='q'
            defaultValue={query.search}
            maxLength={100}
            aria-label='Search the feed'
            placeholder='Search by name or tag'
            className={clsx(fieldClass, 'min-w-0 flex-1 basis-56')}
          />
          <select
            name='type'
            defaultValue={query.type ?? ''}
            aria-label='Kind'
            className={clsx(fieldClass, 'w-auto')}
          >
            <option value=''>Everything</option>
            {CONTENT_TYPES.map(type => (
              <option key={type} value={type}>
                {TYPE_LABELS[type]}
              </option>
            ))}
          </select>
          <button type='submit' className={smallButton}>
            Search
          </button>
        </form>

        {items.length > 0 ? (
          <div className='mt-10'>
            <ContentGrid items={items} />
          </div>
        ) : (
          <div className='mt-10'>
            {filtered || query.page > 1 ? (
              <p className='text-stage-muted'>
                Nothing matches.{' '}
                <Link
                  href={feedHref({ tab: query.tab, type: null, search: '', page: 1 })}
                  className='font-semibold text-stage-pulse hover:underline'
                >
                  See everything
                </Link>
              </p>
            ) : query.tab === 'members' && memberships === 0 ? (
              <>
                <p className='max-w-xl text-stage-muted'>
                  Join an artist&apos;s membership and everything they share with members shows up
                  here.
                </p>
                <div className='mt-6 flex flex-wrap gap-3'>
                  <Link href='/discover' className={primaryButton}>
                    Find artists
                  </Link>
                  <Link href='/feed?tab=new' className={secondaryButton}>
                    See what is free
                  </Link>
                </div>
              </>
            ) : (
              <p className='text-stage-muted'>Nothing has been shared yet.</p>
            )}
          </div>
        )}

        {pages > 1 && (
          <nav aria-label='Pages' className='mt-12 flex items-center justify-center gap-4'>
            {query.page > 1 && (
              <Link href={feedHref({ ...query, page: query.page - 1 })} className={smallButton}>
                Newer
              </Link>
            )}
            <span className='text-sm text-stage-muted'>
              Page {query.page} of {pages}
            </span>
            {query.page < pages && (
              <Link href={feedHref({ ...query, page: query.page + 1 })} className={smallButton}>
                Older
              </Link>
            )}
          </nav>
        )}
      </div>
    </div>
  );
}
