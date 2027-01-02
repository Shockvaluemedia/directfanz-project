import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { FanMemberships } from '@/components/stage/fan-memberships';
import { authOptions } from '@/lib/auth';
import { getFanMemberships } from '@/lib/membership';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your memberships | DirectFanz' };

interface PageProps {
  searchParams: Promise<{ success?: string | string[] }>;
}

// The artists a fan pays every month. Membership checkout returns here.
export default async function FanMembershipsPage({ searchParams }: PageProps) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/fan/subscriptions');
  if (session.user.role !== 'FAN') redirect('/dashboard');

  return (
    <FanMemberships
      memberships={await getFanMemberships(session.user.id)}
      justPaid={(await searchParams).success === 'true'}
    />
  );
}
