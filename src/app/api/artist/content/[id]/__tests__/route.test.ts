jest.mock('@/lib/s3', () => ({ deleteFile: jest.fn() }));

import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { deleteFile } from '@/lib/s3';
import { DELETE } from '../route';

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

  it('keeps the audio object when the database trigger rejects the delete', async () => {
    db.content.delete.mockRejectedValue(new Error('Media is locked by a release order'));

    const res = await remove();

    expect(res.status).toBe(409);
    expect(removeFile).not.toHaveBeenCalled();
  });
});
