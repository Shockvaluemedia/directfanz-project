import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { isActiveMember } from '@/lib/drops';

/**
 * Fan boards: each artist has a discussion board for their fan community.
 * The artist and their active members (any tier) can read and post; everyone
 * else is told it is for members. The artist moderates their own board (pin,
 * lock, remove); an admin can remove anything; authors can remove their own
 * posts. Text is stored and shown as plain text.
 *
 * Parked (src/lib/parked-features.ts, "discussions") until it launches: the
 * /board pages and /api/board routes answer 404.
 */

export const BOARD_STATUS = { VISIBLE: 'VISIBLE', REMOVED: 'REMOVED' } as const;

export const THREADS_PAGE_SIZE = 20;
export const REPLIES_PAGE_SIZE = 50;

/** Posting limits per person, over a rolling window, to slow down floods. */
export const POST_WINDOW_MS = 10 * 60 * 1000;
export const MAX_THREADS_PER_WINDOW = 5;
export const MAX_REPLIES_PER_WINDOW = 30;

export class BoardError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'BoardError';
  }
}

export interface BoardViewer {
  id: string;
  role: string;
}

export type BoardAccess = 'artist' | 'admin' | 'member' | 'none';

export const createThreadSchema = z
  .object({
    title: z.string().trim().min(1, 'Give the thread a title').max(120),
    body: z.string().trim().min(1, 'Write something').max(5000),
  })
  .strict();

export const createReplySchema = z
  .object({ body: z.string().trim().min(1, 'Write something').max(5000) })
  .strict();

export const moderateThreadSchema = z
  .object({
    pinned: z.boolean().optional(),
    locked: z.boolean().optional(),
    remove: z.literal(true).optional(),
  })
  .strict()
  .refine(input => Object.keys(input).length > 0, 'Nothing to change');

/** What this viewer may do on this artist's board. Unknown or non-artist boards: 404. */
export async function getBoardAccess(viewer: BoardViewer, artistId: string): Promise<BoardAccess> {
  const artist = await prisma.users.findUnique({
    where: { id: artistId },
    select: { id: true, role: true },
  });
  if (!artist || artist.role !== 'ARTIST') {
    throw new BoardError('Board not found', 404);
  }
  if (viewer.id === artistId) return 'artist';
  if (viewer.role === 'ADMIN') return 'admin';
  if (await isActiveMember(viewer.id, artistId)) return 'member';
  return 'none';
}

function requireReader(access: BoardAccess) {
  if (access === 'none') {
    throw new BoardError('This board is for members', 403);
  }
}

/** Artist and members post; admins only moderate. */
function requirePoster(access: BoardAccess) {
  if (access !== 'artist' && access !== 'member') {
    throw new BoardError('Only members can post here', 403);
  }
}

const authorSelect = { select: { id: true, displayName: true, avatar: true } } as const;

type Author = { id: string; displayName: string; avatar: string | null };

function publicAuthor(author: Author, artistId: string) {
  return {
    id: author.id,
    displayName: author.displayName,
    avatar: author.avatar,
    isArtist: author.id === artistId,
  };
}

function publicThread(
  thread: {
    id: string;
    artistId: string;
    title: string;
    body: string;
    pinned: boolean;
    locked: boolean;
    replyCount: number;
    lastActivityAt: Date;
    createdAt: Date;
    author: Author;
  },
  viewer: BoardViewer,
  access: BoardAccess
) {
  const moderator = access === 'artist' || access === 'admin';
  return {
    id: thread.id,
    artistId: thread.artistId,
    title: thread.title,
    body: thread.body,
    pinned: thread.pinned,
    locked: thread.locked,
    replyCount: thread.replyCount,
    lastActivityAt: thread.lastActivityAt.toISOString(),
    createdAt: thread.createdAt.toISOString(),
    author: publicAuthor(thread.author, thread.artistId),
    canModerate: access === 'artist' || viewer.role === 'ADMIN',
    canRemove: moderator || thread.author.id === viewer.id,
  };
}

async function checkPostingRate(
  kind: 'thread' | 'reply',
  authorId: string,
  now: Date
): Promise<void> {
  const since = new Date(now.getTime() - POST_WINDOW_MS);
  const recent =
    kind === 'thread'
      ? await prisma.board_threads.count({ where: { authorId, createdAt: { gte: since } } })
      : await prisma.board_replies.count({ where: { authorId, createdAt: { gte: since } } });
  const limit = kind === 'thread' ? MAX_THREADS_PER_WINDOW : MAX_REPLIES_PER_WINDOW;
  if (recent >= limit) {
    throw new BoardError('You are posting too fast. Try again in a few minutes', 429);
  }
}

/** A page of an artist's board: pinned threads first, then the most recently active. */
export async function listThreads(viewer: BoardViewer, artistId: string, cursor?: string) {
  const access = await getBoardAccess(viewer, artistId);
  requireReader(access);

  const threads = await prisma.board_threads.findMany({
    where: { artistId, status: BOARD_STATUS.VISIBLE },
    orderBy: [{ pinned: 'desc' }, { lastActivityAt: 'desc' }, { id: 'desc' }],
    take: THREADS_PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: { author: authorSelect },
  });
  const page = threads.slice(0, THREADS_PAGE_SIZE);
  return {
    access,
    threads: page.map(thread => publicThread(thread, viewer, access)),
    nextCursor: threads.length > THREADS_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}

export async function createThread(
  viewer: BoardViewer,
  artistId: string,
  input: z.infer<typeof createThreadSchema>,
  now: Date = new Date()
) {
  const access = await getBoardAccess(viewer, artistId);
  requirePoster(access);
  await checkPostingRate('thread', viewer.id, now);

  const thread = await prisma.board_threads.create({
    data: {
      id: crypto.randomUUID(),
      artistId,
      authorId: viewer.id,
      title: input.title,
      body: input.body,
      lastActivityAt: now,
    },
    include: { author: authorSelect },
  });
  return publicThread(thread, viewer, access);
}

/** A visible thread, or 404. The board's access rules apply. */
async function loadThread(viewer: BoardViewer, threadId: string) {
  const thread = await prisma.board_threads.findUnique({
    where: { id: threadId },
    include: { author: authorSelect },
  });
  if (!thread || thread.status !== BOARD_STATUS.VISIBLE) {
    throw new BoardError('Thread not found', 404);
  }
  const access = await getBoardAccess(viewer, thread.artistId);
  return { thread, access };
}

/** A thread and a page of its replies, oldest first. */
export async function getThread(viewer: BoardViewer, threadId: string, cursor?: string) {
  const { thread, access } = await loadThread(viewer, threadId);
  requireReader(access);

  const replies = await prisma.board_replies.findMany({
    where: { threadId, status: BOARD_STATUS.VISIBLE },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: REPLIES_PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    include: { author: authorSelect },
  });
  const page = replies.slice(0, REPLIES_PAGE_SIZE);
  const moderator = access === 'artist' || access === 'admin';
  return {
    access,
    thread: publicThread(thread, viewer, access),
    replies: page.map(reply => ({
      id: reply.id,
      body: reply.body,
      createdAt: reply.createdAt.toISOString(),
      author: publicAuthor(reply.author, thread.artistId),
      canRemove: moderator || reply.author.id === viewer.id,
    })),
    nextCursor: replies.length > REPLIES_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}

export async function createReply(
  viewer: BoardViewer,
  threadId: string,
  input: z.infer<typeof createReplySchema>,
  now: Date = new Date()
) {
  const { thread, access } = await loadThread(viewer, threadId);
  requirePoster(access);
  await checkPostingRate('reply', viewer.id, now);

  return prisma.$transaction(async tx => {
    // Bump the thread only while it is still open; a lock or removal that
    // lands first wins and the reply is refused.
    const bumped = await tx.board_threads.updateMany({
      where: { id: threadId, status: BOARD_STATUS.VISIBLE, locked: false },
      data: { replyCount: { increment: 1 }, lastActivityAt: now },
    });
    if (bumped.count !== 1) {
      throw new BoardError('This thread is locked', 409);
    }
    const reply = await tx.board_replies.create({
      data: { id: crypto.randomUUID(), threadId, authorId: viewer.id, body: input.body },
      include: { author: authorSelect },
    });
    return {
      id: reply.id,
      body: reply.body,
      createdAt: reply.createdAt.toISOString(),
      author: publicAuthor(reply.author, thread.artistId),
      canRemove: true,
    };
  });
}

/** Pin or lock (the board's artist, or an admin), or remove (also the author). */
export async function moderateThread(
  viewer: BoardViewer,
  threadId: string,
  input: z.infer<typeof moderateThreadSchema>
) {
  const { thread, access } = await loadThread(viewer, threadId);
  const moderator = access === 'artist' || access === 'admin';

  if ((input.pinned !== undefined || input.locked !== undefined) && !moderator) {
    throw new BoardError('Only the artist can pin or lock threads', 403);
  }
  if (input.remove && !moderator && thread.authorId !== viewer.id) {
    throw new BoardError('You can only remove your own posts', 403);
  }

  const data: { pinned?: boolean; locked?: boolean; status?: string } = {};
  if (input.pinned !== undefined) data.pinned = input.pinned;
  if (input.locked !== undefined) data.locked = input.locked;
  if (input.remove) data.status = BOARD_STATUS.REMOVED;

  await prisma.board_threads.updateMany({
    where: { id: threadId, status: BOARD_STATUS.VISIBLE },
    data,
  });
  return { id: threadId, ...data };
}

/** Remove a reply: its author, the board's artist, or an admin. */
export async function removeReply(viewer: BoardViewer, replyId: string) {
  const reply = await prisma.board_replies.findUnique({
    where: { id: replyId },
    include: { thread: { select: { id: true, artistId: true } } },
  });
  if (!reply || reply.status !== BOARD_STATUS.VISIBLE) {
    throw new BoardError('Reply not found', 404);
  }
  const moderator = viewer.id === reply.thread.artistId || viewer.role === 'ADMIN';
  if (!moderator && reply.authorId !== viewer.id) {
    throw new BoardError('You can only remove your own posts', 403);
  }

  await prisma.$transaction(async tx => {
    const removed = await tx.board_replies.updateMany({
      where: { id: replyId, status: BOARD_STATUS.VISIBLE },
      data: { status: BOARD_STATUS.REMOVED },
    });
    if (removed.count === 1) {
      await tx.board_threads.updateMany({
        where: { id: reply.thread.id, replyCount: { gt: 0 } },
        data: { replyCount: { decrement: 1 } },
      });
    }
  });
  return { id: replyId, status: BOARD_STATUS.REMOVED };
}
