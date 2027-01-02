import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { MembershipManager } from '@/components/stage/membership-manager';
import { authOptions } from '@/lib/auth';
import { getArtistMemberships } from '@/lib/membership';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Membership | DirectFanz' };

export default async function ArtistMembershipPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/tiers');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  return (
    <MembershipManager
      artistId={session.user.id}
      memberships={await getArtistMemberships(session.user.id)}
    />
  );
}
