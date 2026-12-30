import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { LibraryView, type LibraryLink } from '@/components/stage/library-view';
import { authOptions } from '@/lib/auth';
import { getCheckoutResult, getFanLibrary } from '@/lib/fan-library';
import { isFeatureParked } from '@/lib/parked-features';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your library | DirectFanz' };

const LINKS: LibraryLink[] = [
  { href: '/feed', label: 'Feed' },
  { href: '/discover', label: 'Find artists' },
  { href: '/messages', label: 'Messages' },
  { href: '/dashboard/fan/subscriptions', label: 'Memberships' },
  { href: '/settings', label: 'Settings' },
];

interface FanHomeProps {
  searchParams: Promise<{ session_id?: string | string[] }>;
}

// A fan's home: everything they bought, their tickets and their memberships.
// Checkout returns here, so it also says how the payment went.
export default async function FanHomePage({ searchParams }: FanHomeProps) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/fan');
  if (session.user.role !== 'FAN') redirect('/dashboard');

  const { session_id: checkoutId } = await searchParams;
  const [library, notice] = await Promise.all([
    getFanLibrary(session.user.id),
    typeof checkoutId === 'string' ? getCheckoutResult(session.user.id, checkoutId) : null,
  ]);

  return (
    <LibraryView
      name={session.user.name ?? 'Welcome back'}
      library={library}
      links={
        isFeatureParked('campaigns')
          ? LINKS
          : [...LINKS, { href: '/dashboard/fan/campaigns', label: 'Campaigns' }]
      }
      notice={notice}
    />
  );
}
