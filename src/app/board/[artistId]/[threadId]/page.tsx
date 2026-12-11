import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { BOARD_STATUS, BoardError, getThread } from '@/lib/fan-board';
import { BoardLocked, ThreadView } from '@/components/stage/board-view';
import { getBoardViewer, loadBoardArtist } from '../../server';

export const dynamic = 'force-dynamic';

interface ThreadPageProps {
  params: Promise<{ artistId: string; threadId: string }>;
  searchParams: Promise<{ after?: string | string[] }>;
}

export async function generateMetadata({ params }: ThreadPageProps): Promise<Metadata> {
  const artist = await loadBoardArtist((await params).artistId);
  // The thread title stays out of metadata: the board is members-only.
  return { title: artist ? `${artist.displayName} fan board | DirectFanz` : 'Board not found | DirectFanz' };
}

// One thread on an artist's fan board. Parked with the "discussions" feature.
export default async function ThreadPage({ params, searchParams }: ThreadPageProps) {
  const { artistId, threadId } = await params;
  const after = (await searchParams).after;
  const cursor = typeof after === 'string' && after ? after : undefined;

  const artist = await loadBoardArtist(artistId);
  if (!artist) notFound();

  // The thread must belong to this artist's board, whoever is looking.
  const owner = await prisma.board_threads.findUnique({
    where: { id: threadId },
    select: { artistId: true, status: true },
  });
  if (!owner || owner.artistId !== artist.id || owner.status !== BOARD_STATUS.VISIBLE) notFound();

  const viewer = await getBoardViewer();
  if (!viewer) return <BoardLocked artist={artist} signedIn={false} />;

  try {
    const data = await getThread(viewer, threadId, cursor);
    const base = `/board/${artist.id}/${threadId}`;
    return (
      <ThreadView
        artist={artist}
        canPost={data.access === 'artist' || data.access === 'member'}
        thread={data.thread}
        replies={data.replies}
        nextPageHref={data.nextCursor ? `${base}?after=${encodeURIComponent(data.nextCursor)}` : null}
        firstPageHref={cursor ? base : null}
      />
    );
  } catch (error) {
    if (error instanceof BoardError && error.status === 403) {
      return <BoardLocked artist={artist} signedIn />;
    }
    if (error instanceof BoardError && error.status === 404) notFound();
    throw error;
  }
}
