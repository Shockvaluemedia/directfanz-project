import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import type { BoardViewer } from '@/lib/fan-board';

/** The signed-in viewer as the board rules need them, or null. */
export async function getBoardViewer(): Promise<BoardViewer | null> {
  const session = await getServerSession(authOptions);
  const id = session?.user?.id;
  return id ? { id, role: session.user.role ?? 'FAN' } : null;
}

/** An active artist, or null (the page answers 404). */
export function loadBoardArtist(artistId: string) {
  return prisma.users.findFirst({
    where: { id: artistId, role: 'ARTIST', status: 'ACTIVE' },
    select: { id: true, displayName: true, avatar: true },
  });
}
