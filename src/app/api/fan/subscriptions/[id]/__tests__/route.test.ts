/** Memberships are billed on the artist's Stripe account, so changes must go there. */
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';

const { getServerSession } = require('next-auth');
const { DELETE, PUT } = require('../route');
const { POST: RESUME } = require('../resume/route');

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
  currentPeriodEnd: new Date('2099-02-01'),
  cancelAt: null,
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

  const data = () => db.subscriptions.update.mock.calls[0][0].data;
  const artistAccount = { stripeAccount: 'acct_artist' };

  it('lets a canceled membership run to the end of the paid month', async () => {
    const cancel_at = new Date('2099-02-02').getTime() / 1000;
    api.update.mockResolvedValue({ cancel_at });
    const response = await DELETE(request('DELETE'), props);
    expect((await response.json()).endsAt).toBe('2099-02-02T00:00:00.000Z');
    expect(api.update).toHaveBeenCalledWith(
      'sub_live',
      { cancel_at_period_end: true },
      artistAccount
    );
    expect(api.cancel).not.toHaveBeenCalled();
    expect(data()).toEqual({ cancelAt: new Date('2099-02-02'), updatedAt: expect.any(Date) });
  });

  it.each([
    ['the payment failed', { status: 'PAST_DUE' }],
    ['the paid time is over', { currentPeriodEnd: new Date('2020-01-01') }],
  ])('ends it at once when %s', async (_why, over) => {
    db.subscriptions.findUnique.mockResolvedValue({ ...row, ...over });
    expect((await DELETE(request('DELETE'), props)).status).toBe(200);
    expect(api.cancel).toHaveBeenCalledWith('sub_live', artistAccount);
    expect(data().status).toBe('CANCELED');
  });

  it('changes nothing when Stripe refuses or it is already ending', async () => {
    api.update.mockRejectedValue(new Error('down'));
    expect((await DELETE(request('DELETE'), props)).status).toBe(500);
    db.subscriptions.findUnique.mockResolvedValue({ ...row, cancelAt: row.currentPeriodEnd });
    expect((await DELETE(request('DELETE'), props)).status).toBe(400);
    expect(db.subscriptions.update).not.toHaveBeenCalled();
  });

  it('ends a simulated membership now, since nothing was paid and Stripe will not end it', async () => {
    db.subscriptions.findUnique.mockResolvedValue({ ...row, stripeSubscriptionId: 'sim_1' });
    expect((await DELETE(request('DELETE'), props)).status).toBe(200);
    expect(api.update).not.toHaveBeenCalled();
    expect(api.cancel).not.toHaveBeenCalled();
    expect(data().status).toBe('CANCELED');
  });

  it('renews again when the fan keeps it', async () => {
    db.subscriptions.findUnique.mockResolvedValue({ ...row, cancelAt: row.currentPeriodEnd });
    expect((await RESUME(request('POST'), props)).status).toBe(200);
    expect(db.subscriptions.findUnique).toHaveBeenCalledWith({
      where: { id: 'sub-1', fanId: 'fan-1' },
    });
    expect(api.update).toHaveBeenCalledWith(
      'sub_live',
      { cancel_at_period_end: false },
      artistAccount
    );
    expect(data().cancelAt).toBeNull();
  });

  it.each([
    ['was never canceled', {}],
    ['has ended', { status: 'CANCELED', cancelAt: new Date('2020-01-01') }],
  ])('has nothing to keep when it %s', async (_why, over) => {
    db.subscriptions.findUnique.mockResolvedValue({ ...row, ...over });
    expect((await RESUME(request('POST'), props)).status).toBe(400);
    expect(api.update).not.toHaveBeenCalled();
  });

  it('changes the amount on the artist’s account', async () => {
    expect((await PUT(request('PUT', { amount: 5 }), props)).status).toBe(200);
    expect(api.retrieve).toHaveBeenCalledWith('sub_live', { stripeAccount: 'acct_artist' });
    expect(api.update.mock.calls[0][2]).toEqual({ stripeAccount: 'acct_artist' });
  });
});
