/** @jest-environment node */
jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init: { status?: number } = {}) => ({
      status: init.status ?? 200,
      json: async () => data,
    }),
  },
  NextRequest: class {},
}));
jest.mock('next-auth/next', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/account-deletion', () => ({
  GRACE_PERIOD_DAYS: 30,
  deletionBlocker: jest.fn(),
  deletionDate: (date: Date) => date,
}));
jest.mock('@/lib/prisma', () => ({
  prisma: { gdpr_requests: { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() } },
}));

import { getServerSession } from 'next-auth/next';
import { deletionBlocker } from '@/lib/account-deletion';
import { prisma } from '@/lib/prisma';
import { DELETE, POST } from '../route';

const requests = prisma.gdpr_requests as any;
const blocker = deletionBlocker as jest.Mock;
const request = {} as any;

beforeEach(() => {
  jest.clearAllMocks();
  (getServerSession as jest.Mock).mockResolvedValue({ user: { id: 'u1', email: 'a@b.test' } });
  requests.findFirst.mockResolvedValue(null);
  requests.create.mockResolvedValue({ id: 'r1', requestDate: new Date() });
  blocker.mockResolvedValue(null);
});

it('records a request', async () => {
  expect((await POST(request)).status).toBe(200);
  expect(requests.create.mock.calls[0][0].data).toMatchObject({ userId: 'u1', status: 'PENDING' });
});

it('says what has to be settled first, and records nothing', async () => {
  blocker.mockResolvedValue('Fans hold tickets.');
  const res = await POST(request);
  expect(res.status).toBe(409);
  expect((await res.json()).error.message).toBe('Fans hold tickets.');
  expect(requests.create).not.toHaveBeenCalled();
});

it('cancels only a request that is still waiting', async () => {
  requests.updateMany.mockResolvedValue({ count: 0 });
  expect((await DELETE(request)).status).toBe(404);
  expect(requests.updateMany.mock.calls[0][0].where).toMatchObject({
    userId: 'u1',
    status: 'PENDING',
  });
  requests.updateMany.mockResolvedValue({ count: 1 });
  expect((await DELETE(request)).status).toBe(200);
});
