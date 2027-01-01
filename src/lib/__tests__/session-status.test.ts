/** @jest-environment node */
jest.unmock('@/lib/auth');
jest.mock('@/lib/prisma', () => ({ prisma: { users: { findUnique: jest.fn() } } }));

import { SESSION_STATUS_CHECK_MS } from '@/lib/account-status';
import { authOptions } from '@/lib/auth';
import { GDPRComplianceService } from '@/lib/legal-compliance';
import { prisma } from '@/lib/prisma';
import { disconnectWhenAccountCloses } from '@/lib/socket-auth';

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

describe('an open live connection', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is ended once the account closes, and is not checked after it ends', async () => {
    const socket = { disconnect: jest.fn(), on: jest.fn() };
    disconnectWhenAccountCloses(socket, 'u1');
    findUser.mockResolvedValue({ status: 'ACTIVE' });
    await jest.advanceTimersByTimeAsync(SESSION_STATUS_CHECK_MS);
    expect(socket.disconnect).not.toHaveBeenCalled();
    findUser.mockResolvedValue({ status: 'DELETED' });
    await jest.advanceTimersByTimeAsync(SESSION_STATUS_CHECK_MS);
    expect(socket.disconnect).toHaveBeenCalledWith(true);

    socket.on.mock.calls[0][1]();
    findUser.mockClear();
    await jest.advanceTimersByTimeAsync(SESSION_STATUS_CHECK_MS);
    expect(findUser).not.toHaveBeenCalled();
  });
});

it('leaves an old emailed deletion link waiting for the scheduled job', async () => {
  const service = GDPRComplianceService as any;
  jest
    .spyOn(service, 'getRequest')
    .mockResolvedValue({ type: 'DATA_DELETION', status: 'PENDING', verificationToken: 't' });
  const update = jest.spyOn(service, 'updateRequestStatus').mockResolvedValue(undefined);
  expect(await GDPRComplianceService.verifyAndProcessRequest('r1', 't')).toEqual({ success: true });
  expect(update).not.toHaveBeenCalled();
});
