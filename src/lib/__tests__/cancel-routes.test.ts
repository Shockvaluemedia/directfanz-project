const mockAfter = jest.fn();
jest.mock('next/server', () => ({
  after: (work: () => void) => mockAfter(work),
  NextRequest: class {},
  NextResponse: {
    json: (data: unknown, init: { status?: number } = {}) => ({
      status: init.status ?? 200,
      json: async () => data,
    }),
  },
}));
jest.mock('next-auth', () => ({
  getServerSession: jest.fn(async () => ({ user: { id: 'artist', role: 'ARTIST' } })),
}));
jest.mock('@/lib/api-auth', () => ({
  withArtistApi: (request: object, handler: (req: object) => unknown) =>
    handler(Object.assign(request, { user: { id: 'artist' } })),
}));
jest.mock('@/lib/canceled-tickets', () => ({ refundCanceledTickets: jest.fn() }));
jest.mock('@/lib/events', () => ({
  ...jest.requireActual('@/lib/events'),
  updateEvent: jest.fn(),
  toPublicEvent: () => ({}),
}));
jest.mock('@/lib/prisma', () => ({
  prisma: { live_streams: { findUnique: jest.fn(), updateMany: jest.fn() } },
}));

import { PATCH } from '@/app/api/artist/events/[id]/route';
import { GET as RUN } from '@/app/api/cron/ticket-refunds/route';
import { PUT } from '@/app/api/livestream/[streamId]/route';
import { refundCanceledTickets } from '@/lib/canceled-tickets';
import { updateEvent } from '@/lib/events';
import { prisma } from '@/lib/prisma';

const streams = prisma.live_streams as unknown as Record<string, jest.Mock>;
const request = (body?: object, headers = {}) =>
  ({ json: async () => body, headers: new Map(Object.entries(headers)) }) as any;
const party = (status: string, body: object, startedAt: Date | null = null, count = 1) => {
  const row = { id: 'party', status, startedAt, requiresPayment: false, tierIds: '[]' };
  streams.findUnique.mockResolvedValue(row);
  streams.updateMany.mockResolvedValue({ count });
  return PUT(request(body), { params: Promise.resolve({ streamId: 'party' }) });
};
const show = (status: string) => {
  (updateEvent as jest.Mock).mockResolvedValue({ id: 'show', status });
  return PATCH(request({ status }), { params: Promise.resolve({ id: 'show' }) });
};
const refunded = () => {
  mockAfter.mock.calls.forEach(([work]) => work());
  return (refundCanceledTickets as jest.Mock).mock.calls;
};

beforeEach(() => jest.clearAllMocks());

it('refunds after a show is canceled, and not after another change', async () => {
  expect((await show('PUBLISHED')).status).toBe(200);
  expect(refunded()).toEqual([]);
  expect((await show('CANCELED')).status).toBe(200);
  expect(refunded()).toEqual([['show']]);
});

it('refunds after a party is canceled, and not after another change', async () => {
  expect((await party('SCHEDULED', { title: 'New' })).status).toBe(200);
  expect(refunded()).toEqual([]);
  expect((await party('SCHEDULED', { status: 'CANCELLED' })).status).toBe(200);
  expect(refunded()).toEqual([['party']]);
});

it('does not bring a canceled party back', async () => {
  expect((await party('CANCELLED', { status: 'SCHEDULED' })).status).toBe(400);
  expect(streams.updateMany).not.toHaveBeenCalled();
});

it('does not cancel a party that already started', async () => {
  expect((await party('LIVE', { status: 'CANCELLED' }, new Date())).status).toBe(400);
  expect(refunded()).toEqual([]);
});

it('refunds nobody when the party starts while it is being canceled', async () => {
  expect((await party('SCHEDULED', { status: 'CANCELLED' }, null, 0)).status).toBe(409);
  expect(streams.updateMany.mock.calls[0][0].where).toEqual({ id: 'party', startedAt: null });
  expect(refunded()).toEqual([]);
});

it('does not start a party that is canceled at the same moment', async () => {
  expect((await party('SCHEDULED', { status: 'LIVE' }, null, 0)).status).toBe(409);
  expect(streams.updateMany.mock.calls[0][0].where).toEqual({
    id: 'party',
    status: { not: 'CANCELLED' },
  });
});

it('runs on a schedule only with the secret', async () => {
  process.env.CRON_SECRET = 'cron-secret';
  (refundCanceledTickets as jest.Mock).mockResolvedValue({ refunded: 1, failed: 0 });
  expect((await RUN(request())).status).toBe(401);
  const response = await RUN(request(undefined, { authorization: 'Bearer cron-secret' }));
  expect(await response.json()).toEqual({ refunded: 1, failed: 0 });
  delete process.env.CRON_SECRET;
});
