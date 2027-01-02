import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { checkContentAccess } from '@/lib/content-access';
import { prisma } from '@/lib/prisma';
import { DELETE, POST } from '../[id]/like/route';

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/auth', () => ({ authOptions: {} }));
jest.mock('@/lib/content-access', () => ({ checkContentAccess: jest.fn() }));

const db = prisma as any;
const props = { params: Promise.resolve({ id: 'c_1' }) };
const request = () => new NextRequest('http://localhost/api/content/c_1/like', { method: 'POST' });

beforeEach(() => {
  jest.clearAllMocks();
  (getServerSession as jest.Mock).mockResolvedValue({ user: { id: 'fan_1', role: 'FAN' } });
  (checkContentAccess as jest.Mock).mockResolvedValue({ hasAccess: true });
  db.$transaction = jest.fn((work: any) => work(db));
  db.content_likes = { createMany: jest.fn(), deleteMany: jest.fn() };
  db.content = {
    update: jest.fn().mockResolvedValue({ totalLikes: 5 }),
    findUnique: jest.fn().mockResolvedValue({ totalLikes: 4 }),
  };
});

it('counts a new like once and a repeated one not at all', async () => {
  db.content_likes.createMany.mockResolvedValueOnce({ count: 1 });
  expect(await (await POST(request(), props)).json()).toEqual({ liked: true, totalLikes: 5 });

  db.content_likes.createMany.mockResolvedValueOnce({ count: 0 });
  expect(await (await POST(request(), props)).json()).toEqual({ liked: true, totalLikes: 4 });
  expect(db.content.update).toHaveBeenCalledTimes(1);
});

it('takes a like back', async () => {
  db.content_likes.deleteMany.mockResolvedValue({ count: 1 });
  expect((await (await DELETE(request(), props)).json()).liked).toBe(false);
  expect(db.content.update.mock.calls[0][0].data).toEqual({ totalLikes: { increment: -1 } });
});

it('refuses a like on content the fan cannot open', async () => {
  (checkContentAccess as jest.Mock).mockResolvedValue({
    hasAccess: false,
    reason: 'no_subscription',
  });
  expect((await POST(request(), props)).status).toBe(403);
  expect(db.content_likes.createMany).not.toHaveBeenCalled();
});
