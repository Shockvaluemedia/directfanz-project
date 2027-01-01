import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { ContentUploader } from '@/components/stage/content-uploader';
import { getArtistTiers } from '@/lib/artist-content';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Upload | DirectFanz' };

export default async function ArtistUploadPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/upload');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  return <ContentUploader tiers={await getArtistTiers(session.user.id)} />;
}
