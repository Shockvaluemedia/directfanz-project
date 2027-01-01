import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { DropManager } from '@/components/stage/drop-manager';
import { getArtistDrops } from '@/lib/artist-drops';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your drops | DirectFanz' };

export default async function ArtistDropsPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/drops');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  return <DropManager {...await getArtistDrops(session.user.id)} />;
}
