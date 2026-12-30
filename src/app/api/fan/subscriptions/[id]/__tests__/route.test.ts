/** Memberships are billed on the artist's Stripe account, so changes must go there. */
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

const { getServerSession } = require('next-auth');
const { DELETE, PUT } = require('../route');

const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;
const api = stripe.subscriptions as unknown as Record<string, jest.Mock>;
const props = { params: Promise.resolve({ id: 'sub-1' }) };
const request = (method: string, body?: unknown) =>
  new NextRequest('http://localhost:3000/api/fan/subscriptions/sub-1', {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const row = {
  id: 'sub-1',
  fanId: 'fan-1',
  artistId: 'artist-1',
  status: 'ACTIVE',
  stripeSubscriptionId: 'sub_live',
  tiers: { minimumPrice: 3 },
};

describe('/api/fan/subscriptions/[id]', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getServerSession.mockResolvedValue({ user: { id: 'fan-1', role: 'FAN' } });
    db.subscriptions.findUnique.mockResolvedValue(row);
    db.subscriptions.findFirst.mockResolvedValue({ id: 'sub-1' });
    db.artists.findUnique.mockResolvedValue({ stripeAccountId: 'acct_artist' });
    db.subscriptions.update.mockResolvedValue({});
    api.cancel = jest.fn().mockResolvedValue({});
    api.update = jest.fn().mockResolvedValue({});
    api.retrieve = jest
      .fn()
      .mockResolvedValue({ items: { data: [{ id: 'si_1', price: { product: 'prod_1' } }] } });
  });

  it('cancels on the artist’s account', async () => {
    expect((await DELETE(request('DELETE'), props)).status).toBe(200);
    expect(api.cancel).toHaveBeenCalledWith('sub_live', { stripeAccount: 'acct_artist' });
    expect(db.subscriptions.update.mock.calls[0][0].data.status).toBe('CANCELED');
  });

  it('stays active when Stripe refuses', async () => {
    api.cancel.mockRejectedValue(new Error('down'));
    expect((await DELETE(request('DELETE'), props)).status).toBe(500);
    expect(db.subscriptions.update).not.toHaveBeenCalled();
  });

  it('ends a simulated membership without calling Stripe', async () => {
    db.subscriptions.findUnique.mockResolvedValue({ ...row, stripeSubscriptionId: 'sim_1' });
    expect((await DELETE(request('DELETE'), props)).status).toBe(200);
    expect(api.cancel).not.toHaveBeenCalled();
    expect(db.subscriptions.update).toHaveBeenCalled();
  });

  it('changes the amount on the artist’s account', async () => {
    expect((await PUT(request('PUT', { amount: 5 }), props)).status).toBe(200);
    expect(api.retrieve).toHaveBeenCalledWith('sub_live', { stripeAccount: 'acct_artist' });
    expect(api.update.mock.calls[0][2]).toEqual({ stripeAccount: 'acct_artist' });
  });
});
