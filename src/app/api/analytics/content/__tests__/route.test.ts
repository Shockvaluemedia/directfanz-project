jest.mock('@/lib/api-auth', () => ({
  withApi: (_req: unknown, handler: (r: unknown) => unknown) =>
    handler({ user: { id: 'fan-1', role: 'FAN' } }),
}));

import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { POST } from '../route';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const contentId = 'ckv0000000000000000000001';
const post = () =>
  new NextRequest('http://localhost/api/analytics/content', {
    method: 'POST',
    body: JSON.stringify({ contentId }),
  });

const totalViewIncrements = () =>
  db.content.update.mock.calls.filter(([args]) => args.data.totalViews).length;

describe('POST /api/analytics/content', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.content.findUnique.mockResolvedValue({
      id: contentId,
      artistId: 'artist-1',
      type: 'AUDIO',
      visibility: 'PUBLIC',
      tiers: [],
    });
    db.content.update.mockResolvedValue({});
    db.content_views.create.mockResolvedValue({});
    db.content_views.update.mockResolvedValue({});
  });

  it('counts a first view of the day once in totalViews and once in uniqueViews', async () => {
    db.content_views.findFirst.mockResolvedValue(null);
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(totalViewIncrements()).toBe(1);
    expect(
      db.content.update.mock.calls.filter(([args]) => args.data.uniqueViews).length
    ).toBe(1);
  });

  it('counts a repeat view once in totalViews and not in uniqueViews', async () => {
    db.content_views.findFirst.mockResolvedValue({ id: 'v1', maxPercentage: 0 });
    const res = await POST(post());
    expect(res.status).toBe(200);
    expect(totalViewIncrements()).toBe(1);
    expect(
      db.content.update.mock.calls.filter(([args]) => args.data.uniqueViews).length
    ).toBe(0);
  });
});
