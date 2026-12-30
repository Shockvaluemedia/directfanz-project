import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { ContentManager } from '@/components/stage/content-manager';
import {
  CONTENT_PAGE_SIZE,
  CONTENT_TYPES,
  getArtistContent,
  getArtistTiers,
} from '@/lib/artist-content';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your content | DirectFanz' };

interface ArtistContentPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ArtistContentPage({ searchParams }: ArtistContentPageProps) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=/dashboard/artist/content');
  if (session.user.role !== 'ARTIST') redirect('/dashboard');

  const query = await searchParams;
  const text = (value: string | string[] | undefined) => (typeof value === 'string' ? value : '');
  const search = text(query.q).trim().slice(0, 100);
  const type = CONTENT_TYPES.find(option => option === query.type) ?? null;
  const page = Math.min(Math.max(1, parseInt(text(query.page), 10) || 1), 10_000);

  const [{ items, total }, tiers] = await Promise.all([
    getArtistContent(session.user.id, { search, type, page }),
    getArtistTiers(session.user.id),
  ]);

  const pageCount = Math.ceil(total / CONTENT_PAGE_SIZE);
  // Deleting the last item on a page leaves its address past the end.
  if (page > 1 && page > pageCount) {
    const params = new URLSearchParams({
      ...(search ? { q: search } : {}),
      ...(type ? { type } : {}),
      page: String(Math.max(1, pageCount)),
    });
    redirect(`/dashboard/artist/content?${params}`);
  }

  return (
    <ContentManager
      items={items}
      total={total}
      tiers={tiers}
      search={search}
      type={type ?? ''}
      page={page}
      pageCount={pageCount}
    />
  );
}
