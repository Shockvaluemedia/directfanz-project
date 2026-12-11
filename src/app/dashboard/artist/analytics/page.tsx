'use client';

import React, { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/loading';
import { ClientOnly } from '@/components/ui/ClientOnly';
import { EnhancedButton } from '@/components/ui/enhanced-button';
import {
  EnhancedCard,
  EnhancedCardContent,
  EnhancedCardDescription,
  EnhancedCardHeader,
  EnhancedCardTitle,
} from '@/components/ui/enhanced-card';
import AnalyticsDashboard from '@/components/analytics/AnalyticsDashboard';
import { useAnalytics } from '@/hooks/useAnalytics';

// Artist analytics. Every figure on this page comes from stored data:
// AnalyticsDashboard reads /api/analytics (src/lib/audience-analytics.ts) and
// the membership table reads /api/artist/analytics?type=tiers|churn.
// The older RevenueAnalytics / SubscriberAnalytics / ContentPerformanceAnalytics
// components generate sample data and are not used here.

interface TierRow {
  tierId: string;
  tierName: string;
  activeSubscribers: number;
  newThisMonth: number;
  churnThisMonth: number;
  revenue: number;
}

interface ChurnSummary {
  monthlyChurnRate: number;
  retentionRate: number;
  averageLifetime: number;
}

const money = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);

function MembershipTiers() {
  const [tiers, setTiers] = useState<TierRow[] | null>(null);
  const [churn, setChurn] = useState<ChurnSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [tiersRes, churnRes] = await Promise.all([
          fetch('/api/artist/analytics?type=tiers'),
          fetch('/api/artist/analytics?type=churn'),
        ]);
        if (!tiersRes.ok || !churnRes.ok) throw new Error('request failed');
        const [tiersJson, churnJson] = await Promise.all([tiersRes.json(), churnRes.json()]);
        if (!cancelled) {
          setTiers(tiersJson.data ?? []);
          setChurn(churnJson.data ?? null);
        }
      } catch {
        if (!cancelled) setError('Membership numbers could not be loaded.');
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <EnhancedCard variant='elevated'>
      <EnhancedCardHeader>
        <EnhancedCardTitle>Membership tiers</EnhancedCardTitle>
        <EnhancedCardDescription>
          Active members and monthly value per tier. &ldquo;This month&rdquo; is the calendar month so
          far.
        </EnhancedCardDescription>
      </EnhancedCardHeader>
      <EnhancedCardContent>
        {error && <p className='text-sm text-red-700'>{error}</p>}
        {!error && !tiers && <LoadingSpinner size='md' />}
        {tiers && tiers.length === 0 && (
          <p className='text-sm text-gray-600'>
            No membership tiers yet.{' '}
            <Link href='/dashboard/artist/tiers' className='text-indigo-600 underline'>
              Create a tier
            </Link>{' '}
            to start selling memberships.
          </p>
        )}
        {tiers && tiers.length > 0 && (
          <div className='space-y-4'>
            {churn && (
              <dl className='grid grid-cols-1 sm:grid-cols-3 gap-4'>
                <div className='rounded-lg border border-gray-200 p-4'>
                  <dt className='text-xs text-gray-500'>Cancellations this month</dt>
                  <dd className='text-xl font-semibold text-gray-900'>
                    {churn.monthlyChurnRate.toFixed(1)}%
                  </dd>
                </div>
                <div className='rounded-lg border border-gray-200 p-4'>
                  <dt className='text-xs text-gray-500'>Members who never cancelled</dt>
                  <dd className='text-xl font-semibold text-gray-900'>
                    {churn.retentionRate.toFixed(1)}%
                  </dd>
                </div>
                <div className='rounded-lg border border-gray-200 p-4'>
                  <dt className='text-xs text-gray-500'>Average stay before cancelling</dt>
                  <dd className='text-xl font-semibold text-gray-900'>
                    {Math.round(churn.averageLifetime)} days
                  </dd>
                </div>
              </dl>
            )}
            <div className='overflow-x-auto'>
              <table className='w-full text-sm'>
                <thead>
                  <tr className='border-b border-gray-200 text-left text-gray-700'>
                    <th className='py-2 pr-4 font-medium'>Tier</th>
                    <th className='py-2 pr-4 font-medium'>Active members</th>
                    <th className='py-2 pr-4 font-medium'>New this month</th>
                    <th className='py-2 pr-4 font-medium'>Cancelled this month</th>
                    <th className='py-2 font-medium'>Monthly value</th>
                  </tr>
                </thead>
                <tbody>
                  {tiers.map(t => (
                    <tr key={t.tierId} className='border-b border-gray-100'>
                      <td className='py-2 pr-4 text-gray-900'>{t.tierName}</td>
                      <td className='py-2 pr-4'>{t.activeSubscribers}</td>
                      <td className='py-2 pr-4'>{t.newThisMonth}</td>
                      <td className='py-2 pr-4'>{t.churnThisMonth}</td>
                      <td className='py-2'>{money(t.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </EnhancedCardContent>
    </EnhancedCard>
  );
}

export default function ArtistAnalyticsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [timeRange, setTimeRange] = useState<'7d' | '30d' | '90d' | '1y'>('30d');
  const analytics = useAnalytics({
    timeRange,
    enabled: session?.user?.role === 'ARTIST',
  });

  useEffect(() => {
    if (status === 'loading') return;
    if (!session) {
      router.push('/auth/signin');
      return;
    }
    if (session.user.role !== 'ARTIST') {
      router.push('/dashboard/fan');
    }
  }, [session, status, router]);

  const spinner = (
    <div className='min-h-screen flex items-center justify-center'>
      <div className='flex flex-col items-center'>
        <LoadingSpinner size='lg' />
        <p className='mt-3 text-sm text-gray-600'>Loading analytics...</p>
      </div>
    </div>
  );

  if (status === 'loading') return spinner;
  if (!session || session.user.role !== 'ARTIST') return null;

  return (
    <ClientOnly fallback={spinner}>
      <div className='min-h-screen bg-gray-50 p-4 sm:p-6 lg:p-8'>
        <div className='max-w-7xl mx-auto space-y-8'>
          <div className='flex items-center gap-4'>
            <Link href='/dashboard/artist'>
              <EnhancedButton variant='ghost' size='sm' leftIcon={<ArrowLeft className='w-4 h-4' />}>
                Back to Dashboard
              </EnhancedButton>
            </Link>
            <div>
              <h1 className='text-3xl font-bold text-gray-900'>Analytics</h1>
              <p className='text-gray-600 mt-1'>
                Your real revenue, members and content numbers
              </p>
            </div>
          </div>

          <AnalyticsDashboard
            userRole='ARTIST'
            data={analytics.data}
            loading={analytics.loading}
            error={analytics.error}
            timeRange={timeRange}
            onTimeRangeChange={setTimeRange}
          />

          <MembershipTiers />
        </div>
      </div>
    </ClientOnly>
  );
}
