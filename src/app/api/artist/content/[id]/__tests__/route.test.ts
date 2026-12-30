jest.mock('@/lib/s3', () => ({ deleteFile: jest.fn() }));

import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { deleteFile } from '@/lib/s3';
import { DELETE, PUT } from '../route';

const db = prisma as any;
const session = getServerSession as jest.Mock;
const removeFile = deleteFile as jest.Mock;

const content = {
  id: 'content-1',
  artistId: 'artist-1',
  fileUrl: 'private/audio.mp3',
  thumbnailUrl: null as string | null,
};

function remove() {
  return DELETE(new Request('http://localhost/api/artist/content/content-1') as any, {
    params: Promise.resolve({ id: 'content-1' }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  session.mockResolvedValue({ user: { id: 'artist-1', role: 'ARTIST' } });
  db.content.findFirst.mockResolvedValue(content);
  db.content.delete.mockResolvedValue(content);
  db.drops.findMany.mockResolvedValue([{ id: 'drop-1' }]);
  db.purchases.findFirst.mockResolvedValue(null);
  db.$queryRaw.mockResolvedValue([]);
  db.$transaction.mockImplementation((run: (tx: typeof db) => unknown) => run(db));
});

describe('DELETE /api/artist/content/[id]', () => {
  it('removes the stored object only after the content row is gone', async () => {
    const order: string[] = [];
    db.content.delete.mockImplementation(async () => {
      order.push('row');
      return content;
    });
    removeFile.mockImplementation(async () => {
      order.push('file');
    });

    const res = await remove();

    expect(res.status).toBe(200);
    expect(order).toEqual(['row', 'file']);
    expect(removeFile).toHaveBeenCalledWith('private/audio.mp3', 'artist-1');
  });

  it('keeps the audio object when a pilot order locks the recording', async () => {
    db.purchases.findFirst.mockResolvedValue({ id: 'order-1' });

    const res = await remove();

    expect(res.status).toBe(409);
    expect(db.content.delete).not.toHaveBeenCalled();
    expect(removeFile).not.toHaveBeenCalled();
  });

  it('keeps content that fans bought in a drop', async () => {
    db.$queryRaw.mockResolvedValue([{ claimed: 1 }]);

    expect((await remove()).status).toBe(409);
    expect(db.content.delete).not.toHaveBeenCalled();
    expect(removeFile).not.toHaveBeenCalled();
  });

  it('keeps the audio object when the database trigger rejects the delete', async () => {
    db.content.delete.mockRejectedValue(new Error('Media is locked by a release order'));

    const res = await remove();

    expect(res.status).toBe(409);
    expect(removeFile).not.toHaveBeenCalled();
  });
});

describe('PUT /api/artist/content/[id]', () => {
  const update = (body: unknown) =>
    PUT(
      new Request('http://localhost/api/artist/content/content-1', {
        method: 'PUT',
        body: JSON.stringify(body),
      }) as any,
      { params: Promise.resolve({ id: 'content-1' }) }
    );

  beforeEach(() => {
    db.content.update.mockResolvedValue(content);
    db.tiers.count.mockResolvedValue(1);
  });

  it('stores tags as text and the new visibility', async () => {
    expect((await update({ tags: ['a'], visibility: 'PUBLIC' })).status).toBe(200);
    expect(db.content.update.mock.calls[0][0].data).toMatchObject({
      tags: '["a"]',
      visibility: 'PUBLIC',
      tiers: { set: [] },
    });
  });

  it('takes every membership off something made private', async () => {
    await update({ visibility: 'PRIVATE', tierIds: ['tier-1'] });
    expect(db.content.update.mock.calls[0][0].data.tiers).toEqual({ set: [] });
  });

  it('refuses members-only content that no membership unlocks', async () => {
    expect((await update({ visibility: 'SUBSCRIBERS_ONLY', tierIds: [] })).status).toBe(400);
    expect(db.content.update).not.toHaveBeenCalled();
  });
});
