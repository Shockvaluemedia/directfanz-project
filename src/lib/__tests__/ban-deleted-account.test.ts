/** @jest-environment node */
jest.mock('@/lib/prisma', () => {
  const prisma: any = {
    users: { findUnique: jest.fn(), updateMany: jest.fn() },
    refresh_tokens: { updateMany: jest.fn() },
  };
  prisma.$transaction = (work: any) => work(prisma);
  return { prisma };
});

import { setUserBanned } from '@/lib/admin-moderation';
import { prisma } from '@/lib/prisma';

const users = prisma.users as any;
const user = { id: 'u1', role: 'FAN', status: 'BANNED' };

beforeEach(() => {
  jest.clearAllMocks();
  // Read before a deletion that commits just before the update.
  users.findUnique.mockResolvedValue(user);
});

it.each([true, false])('never changes an account deleted meanwhile (ban: %s)', async isBanned => {
  users.updateMany.mockResolvedValue({ count: 0 });
  await expect(setUserBanned({ userId: 'u1', adminId: 'a1', isBanned })).rejects.toMatchObject({
    status: 409,
  });
  expect(users.updateMany.mock.calls[0][0].where.status).toEqual({ not: 'DELETED' });
  expect(prisma.refresh_tokens.updateMany).not.toHaveBeenCalled();
});

it('bans an open account and ends its refresh tokens', async () => {
  users.updateMany.mockResolvedValue({ count: 1 });
  await setUserBanned({ userId: 'u1', adminId: 'a1', isBanned: true });
  expect(prisma.refresh_tokens.updateMany).toHaveBeenCalled();
});
