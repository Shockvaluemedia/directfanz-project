import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { ArtistHome, type ArtistTool } from '@/components/stage/artist-home';
import { getArtistOverview } from '@/lib/artist-overview';
import { authOptions } from '@/lib/auth';
import { isFeatureParked } from '@/lib/parked-features';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Artist dashboard | DirectFanz' };

function toolsFor(artistId: string): ArtistTool[] {
  const tool = (href: string, label: string, note: string) => ({ href, label, note });
  return [
    tool('/dashboard/artist/content', 'Content', 'Edit, hide or remove what you uploaded'),
    tool('/dashboard/artist/drops', 'Drops', 'Sell a single, an EP or a bundle'),
    tool('/dashboard/artist/tiers', 'Membership', 'Set your price and what members get'),
    tool('/dashboard/artist/livestreams', 'Listening parties', 'Schedule a live stream'),
    ...(isFeatureParked('events')
      ? []
      : [tool('/dashboard/artist/events', 'Live shows', 'Sell tickets and check fans in')]),
    ...(isFeatureParked('discussions')
      ? []
      : [tool(`/board/${artistId}`, 'Fan board', 'Talk with your members')]),
    ...(isFeatureParked('campaigns')
      ? []
      : [tool('/dashboard/artist/campaigns', 'Campaigns', 'Run a fan challenge')]),
    tool('/dashboard/artist/payouts', 'Payouts', 'Where your money goes'),
    tool('/messages', 'Messages', 'Chat with your fans'),
    tool('/dashboard/artist/analytics', 'Analytics', 'Members, sales and views over time'),
    tool('/dashboard/artist/reports', 'Release report', 'Sales, costs and profit for each drop'),
    tool('/settings', 'Settings', 'Your profile, password and notifications'),
  ];
}

export default async function ArtistDashboardPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  return (
    <ArtistHome
      artistId={session.user.id}
      name={session.user.name ?? 'Welcome back'}
      overview={await getArtistOverview(session.user.id)}
      tools={toolsFor(session.user.id)}
    />
  );
}
