import type { Metadata } from 'next';
import Link from 'next/link';
import AIInsightsDashboard from '@/components/admin/AIInsightsDashboard';
import { AdminPage, Figure } from '@/components/stage/admin';
import { Eyebrow, formatMoney } from '@/components/stage/primitives';
import { LocalTime } from '@/components/stage/time';
import { getAdminOverview } from '@/lib/admin-overview';
import { isFeatureParked } from '@/lib/parked-features';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Admin | DirectFanz' };

const count = (value: number) => value.toLocaleString('en-US');

export default async function AdminDashboardPage() {
  const overview = await getAdminOverview();
  return (
    <AdminPage current='/admin/dashboard' title='Overview'>
      <section
        aria-label='Numbers'
        className='mt-8 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4'
      >
        <Figure
          label='Open reports'
          value={count(overview.openReports)}
          note={overview.openReports > 0 ? 'Waiting for a decision' : 'Nothing waiting'}
          href='/admin/moderation'
        />
        <Figure
          label='Content to review'
          value={count(overview.awaitingReview)}
          note={`${count(overview.contentItems)} items in all`}
          href='/admin/content'
        />
        <Figure
          label='Fans paid, last 30 days'
          value={formatMoney(overview.salesMonth)}
          note={`${formatMoney(overview.salesTotal)} in all, before fees`}
          href='/admin/analytics'
        />
        <Figure label='Active memberships' value={count(overview.activeMemberships)} />
        <Figure
          label='People'
          value={count(overview.users)}
          note={`${count(overview.newUsers)} new this week`}
          href='/admin/users'
        />
        <Figure label='Artists' value={count(overview.artists)} href='/admin/users' />
        <Figure label='Fans' value={count(overview.fans)} href='/admin/users' />
        <Figure label='Banned accounts' value={count(overview.bannedUsers)} href='/admin/users' />
      </section>

      <section className='mt-12'>
        <Eyebrow>Latest activity</Eyebrow>
        {overview.activity.length === 0 ? (
          <p className='mt-4 text-stage-muted'>Nothing has happened yet.</p>
        ) : (
          <ul className='mt-4 divide-y divide-stage-line rounded-media border border-stage-line bg-stage-surface'>
            {overview.activity.map(item => (
              <li
                key={item.id}
                className='flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 px-5 py-3'
              >
                {item.href ? (
                  <Link href={item.href} className='text-stage-text hover:text-stage-pulse'>
                    {item.text}
                  </Link>
                ) : (
                  <span className='text-stage-text'>{item.text}</span>
                )}
                <LocalTime iso={item.createdAt} className='text-sm text-stage-subtle' />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* AI insights are parked for launch (see src/lib/parked-features.ts). */}
      {!isFeatureParked('ai') && (
        <section className='mt-12'>
          <AIInsightsDashboard />
        </section>
      )}
    </AdminPage>
  );
}
