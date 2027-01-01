import type { Metadata } from 'next';
import Link from 'next/link';
import { AdminPage, ChoiceLink, Figure } from '@/components/stage/admin';
import { Eyebrow, formatMoney } from '@/components/stage/primitives';
import {
  ADMIN_PERIODS,
  getAdminAnalytics,
  isAdminPeriod,
  type AdminPeriod,
} from '@/lib/admin-overview';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Analytics | DirectFanz admin' };

const PERIOD_LABELS: Record<AdminPeriod, string> = {
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
  '1y': '1 year',
};

const count = (value: number) => value.toLocaleString('en-US');

export default async function AdminAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const requested = (await searchParams).period;
  const period = isAdminPeriod(requested) ? requested : '30d';
  const data = await getAdminAnalytics(period);

  return (
    <AdminPage current='/admin/analytics' title='Analytics'>
      <nav aria-label='Period' className='mt-6 flex flex-wrap gap-2'>
        {(Object.keys(ADMIN_PERIODS) as AdminPeriod[]).map(key => (
          <ChoiceLink
            key={key}
            href={`/admin/analytics?period=${key}`}
            current={key === period ? 'true' : undefined}
          >
            {PERIOD_LABELS[key]}
          </ChoiceLink>
        ))}
      </nav>

      <section
        aria-label='Numbers'
        className='mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
      >
        <Figure
          label='Fans paid'
          value={formatMoney(data.sales)}
          note='Memberships and purchases, before fees'
        />
        <Figure label='New artists' value={count(data.newArtists)} />
        <Figure label='New fans' value={count(data.newFans)} />
        <Figure label='New memberships' value={count(data.newMemberships)} />
        <Figure label='Memberships ended' value={count(data.endedMemberships)} />
        <Figure label='Comments' value={count(data.comments)} />
      </section>

      <div className='mt-12 grid gap-10 lg:grid-cols-2'>
        <section>
          <Eyebrow>Artists by what fans paid</Eyebrow>
          {data.topArtists.length === 0 ? (
            <p className='mt-4 text-stage-muted'>No payments in this period.</p>
          ) : (
            <ol className='mt-4 divide-y divide-stage-line rounded-media border border-stage-line bg-stage-surface'>
              {data.topArtists.map(artist => (
                <li key={artist.id} className='flex justify-between gap-4 px-5 py-3'>
                  <Link
                    href={`/membership/${artist.id}`}
                    className='truncate text-stage-text hover:text-stage-pulse'
                  >
                    {artist.name}
                  </Link>
                  <span className='tabular-nums text-stage-muted'>
                    {formatMoney(artist.amount)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <section>
          <Eyebrow>Uploads by kind</Eyebrow>
          {data.uploads.length === 0 ? (
            <p className='mt-4 text-stage-muted'>No uploads in this period.</p>
          ) : (
            <ul className='mt-4 divide-y divide-stage-line rounded-media border border-stage-line bg-stage-surface'>
              {data.uploads.map(row => (
                <li key={row.type} className='flex justify-between px-5 py-3'>
                  <span className='capitalize text-stage-text'>{row.type}</span>
                  <span className='tabular-nums text-stage-muted'>{count(row.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AdminPage>
  );
}
