/** @jest-environment node */
jest.mock('@/lib/prisma', () => ({
  prisma: { users: { findUnique: jest.fn() }, $transaction: jest.fn() },
}));

import { setUserBanned } from '@/lib/admin-moderation';
import { prisma } from '@/lib/prisma';

it.each([true, false])('never changes a deleted account (ban: %s)', async isBanned => {
  (prisma.users.findUnique as jest.Mock).mockResolvedValue({
    id: 'u1',
    role: 'FAN',
    status: 'DELETED',
  });
  await expect(setUserBanned({ userId: 'u1', adminId: 'a1', isBanned })).rejects.toMatchObject({
    status: 409,
  });
  expect(prisma.$transaction).not.toHaveBeenCalled();
});
