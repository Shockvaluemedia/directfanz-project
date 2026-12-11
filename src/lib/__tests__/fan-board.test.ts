import { prisma } from '@/lib/prisma';
import {
  BoardError,
  createReply,
  createReplySchema,
  createThread,
  createThreadSchema,
  getBoardAccess,
  getThread,
  listThreads,
  MAX_THREADS_PER_WINDOW,
  moderateThread,
  moderateThreadSchema,
  removeReply,
  THREADS_PAGE_SIZE,
} from '@/lib/fan-board';

const db = prisma as any;
const NOW = new Date('2026-12-11T12:00:00Z');

const artist = { id: 'artist_1', role: 'ARTIST' };
const member = { id: 'fan_1', role: 'FAN' };
const stranger = { id: 'fan_2', role: 'FAN' };
const admin = { id: 'admin_1', role: 'ADMIN' };

const author = (id: string) => ({ id, displayName: `User ${id}`, avatar: null });

function thread(overrides: Record<string, unknown> = {}) {
  return {
    id: 'th_1',
    artistId: 'artist_1',
    authorId: 'fan_1',
    title: 'Favourite song?',
    body: 'Mine is the opener.',
    pinned: false,
    locked: false,
    status: 'VISIBLE',
    replyCount: 2,
    lastActivityAt: NOW,
    createdAt: NOW,
    author: author('fan_1'),
    ...overrides,
  };
}

/** The board belongs to an ARTIST; fan_1 is an active member, fan_2 is not. */
function setUpBoard() {
  db.users.findUnique.mockImplementation(({ where }: any) =>
    Promise.resolve(where.id === 'artist_1' ? { id: 'artist_1', role: 'ARTIST' } : { id: where.id, role: 'FAN' })
  );
  db.subscriptions.findFirst.mockImplementation(({ where }: any) =>
    Promise.resolve(where.fanId === 'fan_1' && where.artistId === 'artist_1' ? { id: 'sub_1' } : null)
  );
}

function mockTransaction() {
  const tx = {
    board_threads: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    board_replies: {
      create: jest.fn().mockImplementation(({ data }: any) =>
        Promise.resolve({ ...data, createdAt: NOW, author: author(data.authorId) })
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  db.$transaction.mockImplementation((callback: (client: unknown) => unknown) => callback(tx));
  return tx;
}

beforeEach(() => {
  jest.clearAllMocks();
  setUpBoard();
  db.board_threads.count.mockResolvedValue(0);
  db.board_replies.count.mockResolvedValue(0);
});

describe('who can use a board', () => {
  it('lets the artist, admins and active members in, and keeps others out', async () => {
    await expect(getBoardAccess(artist, 'artist_1')).resolves.toBe('artist');
    await expect(getBoardAccess(admin, 'artist_1')).resolves.toBe('admin');
    await expect(getBoardAccess(member, 'artist_1')).resolves.toBe('member');
    await expect(getBoardAccess(stranger, 'artist_1')).resolves.toBe('none');
    expect(db.subscriptions.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { fanId: 'fan_1', artistId: 'artist_1', status: 'ACTIVE' } })
    );
  });

  it('has no board for someone who is not an artist', async () => {
    await expect(getBoardAccess(member, 'fan_2')).rejects.toMatchObject({ status: 404 });
  });

  it('tells a non-member the board is for members, without showing threads', async () => {
    await expect(listThreads(stranger, 'artist_1')).rejects.toMatchObject({
      status: 403,
      message: 'This board is for members',
    });
    expect(db.board_threads.findMany).not.toHaveBeenCalled();
    db.board_threads.findUnique.mockResolvedValue(thread());
    await expect(getThread(stranger, 'th_1')).rejects.toMatchObject({ status: 403 });
    expect(db.board_replies.findMany).not.toHaveBeenCalled();
  });

  it('lets admins read and moderate but not post', async () => {
    await expect(
      createThread(admin, 'artist_1', { title: 't', body: 'b' })
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('threads', () => {
  it('lists visible threads, pinned first, with a cursor for the next page', async () => {
    const rows = Array.from({ length: THREADS_PAGE_SIZE + 1 }, (_, i) => thread({ id: `th_${i}` }));
    db.board_threads.findMany.mockResolvedValue(rows);
    const page = await listThreads(member, 'artist_1');
    const query = db.board_threads.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ artistId: 'artist_1', status: 'VISIBLE' });
    expect(query.orderBy[0]).toEqual({ pinned: 'desc' });
    expect(page.threads).toHaveLength(THREADS_PAGE_SIZE);
    expect(page.nextCursor).toBe(`th_${THREADS_PAGE_SIZE - 1}`);
    expect(page.threads[0]).toMatchObject({ canModerate: false, canRemove: true });
    expect(page.threads[0]).not.toHaveProperty('status');
  });

  it('marks the artist as the artist and lets them moderate', async () => {
    db.board_threads.findMany.mockResolvedValue([thread({ authorId: 'artist_1', author: author('artist_1') })]);
    const page = await listThreads(artist, 'artist_1');
    expect(page.threads[0].author.isArtist).toBe(true);
    expect(page.threads[0]).toMatchObject({ canModerate: true, canRemove: true });
  });

  it('creates a thread for a member and refuses a non-member', async () => {
    db.board_threads.create.mockImplementation(({ data }: any) =>
      Promise.resolve({ ...data, pinned: false, locked: false, replyCount: 0, createdAt: NOW, author: author(data.authorId) })
    );
    const created = await createThread(member, 'artist_1', { title: 'Hi', body: 'Hello' }, NOW);
    expect(db.board_threads.create.mock.calls[0][0].data).toMatchObject({
      artistId: 'artist_1',
      authorId: 'fan_1',
      title: 'Hi',
      body: 'Hello',
    });
    expect(created.author.isArtist).toBe(false);
    await expect(
      createThread(stranger, 'artist_1', { title: 'Hi', body: 'Hello' }, NOW)
    ).rejects.toMatchObject({ status: 403 });
  });

  it('slows down someone posting too many threads', async () => {
    db.board_threads.count.mockResolvedValue(MAX_THREADS_PER_WINDOW);
    await expect(
      createThread(member, 'artist_1', { title: 'Hi', body: 'Hello' }, NOW)
    ).rejects.toMatchObject({ status: 429 });
    expect(db.board_threads.create).not.toHaveBeenCalled();
  });

  it('validates and trims input', () => {
    expect(createThreadSchema.parse({ title: '  Hi  ', body: ' x ' })).toEqual({ title: 'Hi', body: 'x' });
    expect(() => createThreadSchema.parse({ title: ' ', body: 'x' })).toThrow();
    expect(() => createThreadSchema.parse({ title: 'x'.repeat(121), body: 'x' })).toThrow();
    expect(() => createReplySchema.parse({ body: 'x'.repeat(5001) })).toThrow();
    expect(() => moderateThreadSchema.parse({})).toThrow();
    expect(() => moderateThreadSchema.parse({ remove: false })).toThrow();
  });

  it('hides removed threads', async () => {
    db.board_threads.findUnique.mockResolvedValue(thread({ status: 'REMOVED' }));
    await expect(getThread(artist, 'th_1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('replies', () => {
  beforeEach(() => db.board_threads.findUnique.mockResolvedValue(thread()));

  it('shows visible replies oldest first', async () => {
    db.board_replies.findMany.mockResolvedValue([
      { id: 'r_1', body: 'Same', createdAt: NOW, author: author('artist_1') },
    ]);
    const data = await getThread(member, 'th_1');
    expect(db.board_replies.findMany.mock.calls[0][0].where).toEqual({ threadId: 'th_1', status: 'VISIBLE' });
    expect(data.replies[0]).toMatchObject({ body: 'Same', author: { isArtist: true }, canRemove: false });
  });

  it('adds a reply and bumps the thread in one transaction, only while it is open', async () => {
    const tx = mockTransaction();
    const reply = await createReply(member, 'th_1', { body: 'Agreed' }, NOW);
    expect(tx.board_threads.updateMany).toHaveBeenCalledWith({
      where: { id: 'th_1', status: 'VISIBLE', locked: false },
      data: { replyCount: { increment: 1 }, lastActivityAt: NOW },
    });
    expect(tx.board_replies.create.mock.calls[0][0].data).toMatchObject({ threadId: 'th_1', authorId: 'fan_1', body: 'Agreed' });
    expect(reply.canRemove).toBe(true);
  });

  it('refuses a reply to a locked thread', async () => {
    const tx = mockTransaction();
    tx.board_threads.updateMany.mockResolvedValue({ count: 0 });
    await expect(createReply(member, 'th_1', { body: 'Agreed' }, NOW)).rejects.toMatchObject({ status: 409 });
    expect(tx.board_replies.create).not.toHaveBeenCalled();
  });

  it('lets the author, the artist or an admin remove a reply, and nobody else', async () => {
    db.board_replies.findUnique.mockResolvedValue({
      id: 'r_1',
      authorId: 'fan_1',
      status: 'VISIBLE',
      thread: { id: 'th_1', artistId: 'artist_1' },
    });
    for (const viewer of [member, artist, admin]) {
      const tx = mockTransaction();
      await removeReply(viewer, 'r_1');
      expect(tx.board_replies.updateMany).toHaveBeenCalledWith({
        where: { id: 'r_1', status: 'VISIBLE' },
        data: { status: 'REMOVED' },
      });
      expect(tx.board_threads.updateMany).toHaveBeenCalledWith({
        where: { id: 'th_1', replyCount: { gt: 0 } },
        data: { replyCount: { decrement: 1 } },
      });
    }
    mockTransaction();
    await expect(removeReply(stranger, 'r_1')).rejects.toBeInstanceOf(BoardError);
  });
});

describe('moderation', () => {
  beforeEach(() => {
    db.board_threads.findUnique.mockResolvedValue(thread());
    db.board_threads.updateMany.mockResolvedValue({ count: 1 });
  });

  it('lets the artist pin and lock, but not a member', async () => {
    await moderateThread(artist, 'th_1', { pinned: true, locked: true });
    expect(db.board_threads.updateMany).toHaveBeenCalledWith({
      where: { id: 'th_1', status: 'VISIBLE' },
      data: { pinned: true, locked: true },
    });
    await expect(moderateThread(member, 'th_1', { pinned: true })).rejects.toMatchObject({ status: 403 });
  });

  it('lets an author remove their own thread, even after their membership ends', async () => {
    db.subscriptions.findFirst.mockResolvedValue(null);
    await moderateThread(member, 'th_1', { remove: true });
    expect(db.board_threads.updateMany.mock.calls[0][0].data).toEqual({ status: 'REMOVED' });
  });

  it("does not let someone remove another person's thread", async () => {
    await expect(moderateThread(stranger, 'th_1', { remove: true })).rejects.toMatchObject({ status: 403 });
  });

  it("does not let another artist moderate this artist's board", async () => {
    db.users.findUnique.mockImplementation(({ where }: any) =>
      Promise.resolve({ id: where.id, role: 'ARTIST' })
    );
    const otherArtist = { id: 'artist_2', role: 'ARTIST' };
    await expect(moderateThread(otherArtist, 'th_1', { locked: true })).rejects.toMatchObject({ status: 403 });
  });
});
