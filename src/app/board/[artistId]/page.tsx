import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BoardError, listThreads } from '@/lib/fan-board';
import { BoardLocked, BoardView } from '@/components/stage/board-view';
import { getBoardViewer, loadBoardArtist } from '../server';

export const dynamic = 'force-dynamic';

interface BoardPageProps {
  params: Promise<{ artistId: string }>;
}

export async function generateMetadata({ params }: BoardPageProps): Promise<Metadata> {
  const artist = await loadBoardArtist((await params).artistId);
  if (!artist) return { title: 'Board not found | DirectFanz' };
  return { title: `${artist.displayName} fan board | DirectFanz` };
}

// An artist's members-only fan board. Parked with the "discussions" feature
// (middleware answers 404 until it is switched on). Rules live in
// src/lib/fan-board.ts; this page only shows what they allow.
export default async function BoardPage({ params }: BoardPageProps) {
  const artist = await loadBoardArtist((await params).artistId);
  if (!artist) notFound();

  const viewer = await getBoardViewer();
  if (!viewer) return <BoardLocked artist={artist} signedIn={false} />;

  try {
    const page = await listThreads(viewer, artist.id);
    return (
      <BoardView
        artist={artist}
        canPost={page.access === 'artist' || page.access === 'member'}
        threads={page.threads}
        nextCursor={page.nextCursor}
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
