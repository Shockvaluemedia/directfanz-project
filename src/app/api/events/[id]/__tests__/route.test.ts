jest.mock('next-auth', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/auth', () => ({ authOptions: {} }));

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
import { GET } from '../route';

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const session = getServerSession as jest.Mock;
const get = (id = 'ev_1') =>
  GET(new NextRequest(`http://localhost/api/events/${id}`), { params: Promise.resolve({ id }) });

const publishedEvent = {
  id: 'ev_1',
  artistId: 'artist_1',
  title: 'Nahvee live',
  description: null,
  venueName: 'The Hall',
  address: null,
  city: 'Chicago',
  startsAt: new Date('2027-01-20T02:00:00Z'),
  endsAt: null,
  timezone: 'America/Chicago',
  ticketPrice: 25,
  currency: 'usd',
  salesStartAt: null,
  presaleStartsAt: null,
  capacity: 100,
  soldCount: 2,
  reservedCount: 0,
  status: 'PUBLISHED',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
};

describe('GET /api/events/:id', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    db.events.findUnique.mockResolvedValue(publishedEvent);
  });

  it('hides drafts', async () => {
    db.events.findUnique.mockResolvedValue({ ...publishedEvent, status: 'DRAFT' });
    expect((await get()).status).toBe(404);
  });

  it("returns every paid ticket code the fan holds, and only the fan's own", async () => {
    session.mockResolvedValue({ user: { id: 'fan_1' } });
    db.purchases.findMany.mockResolvedValue([{ id: 'p_1' }, { id: 'p_2' }]);
    const body = await (await get()).json();
    expect(body.data.myTicketCodes).toEqual(['p_1', 'p_2']);
    expect(body.data.myTicketCode).toBe('p_1');
    expect(db.purchases.findMany.mock.calls[0][0].where).toMatchObject({
      fanId: 'fan_1',
      itemType: 'EVENT_TICKET',
      itemId: 'ev_1',
      status: 'PAID',
    });
  });

  it('returns no codes when signed out', async () => {
    session.mockResolvedValue(null);
    const body = await (await get()).json();
    expect(body.data.myTicketCodes).toEqual([]);
    expect(db.purchases.findMany).not.toHaveBeenCalled();
  });
});
