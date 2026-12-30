jest.mock('@/lib/prisma', () => ({
  prisma: { content: { findMany: jest.fn(), count: jest.fn() }, tiers: { findMany: jest.fn() } },
}));

import { getArtistContent } from '@/lib/artist-content';
import { prisma } from '@/lib/prisma';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const row = (overrides: Record<string, unknown> = {}) => ({
  id: 'c1',
  title: 'Song',
  description: null,
  type: 'AUDIO',
  thumbnailUrl: null,
  visibility: 'PUBLIC',
  status: 'PUBLISHED',
  tags: '["tour"]',
  totalViews: 4,
  totalLikes: 1,
  createdAt: new Date('2027-01-01T00:00:00Z'),
  tiers: [],
  _count: { drop_content: 0 },
  ...overrides,
});

describe('getArtistContent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.content.count.mockResolvedValue(3);
  });

  it('says who can really open each item', async () => {
    db.content.findMany.mockResolvedValue([
      row(),
      row({ visibility: 'PRIVATE' }),
      row({ visibility: 'PRIVATE', tiers: [{ id: 't1' }] }),
      row({ visibility: 'SUBSCRIBERS_ONLY', tiers: [{ id: 't1' }], status: 'REJECTED' }),
    ]);

    const { items, total } = await getArtistContent('artist', { search: '', type: null, page: 1 });

    expect(total).toBe(3);
    expect(items.map(item => item.audience)).toEqual([
      'PUBLIC',
      'PRIVATE',
      'SUBSCRIBERS_ONLY',
      'SUBSCRIBERS_ONLY',
    ]);
    expect(items[3].removed).toBe(true);
    expect(items[0]).toMatchObject({ views: 4, tags: ['tour'], description: '' });
  });

  it('keeps every search inside the artist’s own uploads', async () => {
    db.content.findMany.mockResolvedValue([]);

    await getArtistContent('artist', { search: 'tour', type: 'AUDIO', page: 3 });

    const query = db.content.findMany.mock.calls[0][0];
    expect(query.where).toMatchObject({ artistId: 'artist', type: 'AUDIO' });
    expect(query.skip).toBe(40);
  });
});
