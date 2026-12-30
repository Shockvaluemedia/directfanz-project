import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { PartyManager } from '@/components/stage/party-manager';
import { getArtistTiers } from '@/lib/artist-content';
import { getArtistParties } from '@/lib/artist-parties';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Listening parties | DirectFanz' };

export default async function ArtistPartiesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/livestreams');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  const [parties, tiers] = await Promise.all([
    getArtistParties(session.user.id),
    getArtistTiers(session.user.id),
  ]);
  return <PartyManager parties={parties} tiers={tiers} />;
}
