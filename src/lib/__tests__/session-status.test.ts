/** @jest-environment node */
jest.unmock('@/lib/auth');
jest.mock('@/lib/prisma', () => ({ prisma: { users: { findUnique: jest.fn() } } }));

import { authOptions, SESSION_STATUS_CHECK_MS } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

const findUser = prisma.users.findUnique as unknown as jest.Mock;
const refresh = (statusCheckedAt: number) =>
  authOptions.callbacks!.jwt!({ token: { id: 'u1', statusCheckedAt } } as any);
const stale = () => Date.now() - SESSION_STATUS_CHECK_MS - 1;

beforeEach(() => findUser.mockReset());

describe('an open session', () => {
  it.each(['DELETED', 'BANNED'])('ends once the account is %s', async status => {
    findUser.mockResolvedValue({ status });
    await expect(refresh(stale())).rejects.toThrow(/closed/);
  });

  it('goes on for an active account, and is not looked up again for a while', async () => {
    findUser.mockResolvedValue({ status: 'ACTIVE' });
    const token = await refresh(stale());
    expect(token.statusCheckedAt as number).toBeGreaterThan(Date.now() - 5000);
    await refresh(token.statusCheckedAt as number);
    expect(findUser).toHaveBeenCalledTimes(1);
  });

  it('survives a database error', async () => {
    findUser.mockRejectedValue(new Error('down'));
    await expect(refresh(stale())).resolves.toMatchObject({ id: 'u1' });
  });
});
