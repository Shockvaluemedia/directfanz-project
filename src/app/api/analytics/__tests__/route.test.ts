jest.mock('next-auth/next', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/auth', () => ({ authOptions: {} }));
jest.mock('@/lib/security/middleware', () => ({
  applyRateLimit: jest.fn().mockResolvedValue({ success: true }),
}));
jest.mock('@/lib/audience-analytics', () => {
  const actual = jest.requireActual('@/lib/audience-analytics');
  return { ...actual, getAudienceAnalytics: jest.fn().mockResolvedValue({ ok: true }) };
});

import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { getAudienceAnalytics } from '@/lib/audience-analytics';
import { GET } from '../route';

const session = getServerSession as jest.Mock;
const analytics = getAudienceAnalytics as jest.Mock;
const req = (qs = '') => new NextRequest(`http://localhost/api/analytics${qs}`);

describe('GET /api/analytics', () => {
  beforeEach(() => jest.clearAllMocks());

  it('requires a session', async () => {
    session.mockResolvedValue(null);
    expect((await GET(req())).status).toBe(401);
  });

  it('refuses fans', async () => {
    session.mockResolvedValue({ user: { id: 'fan-1', role: 'FAN' } });
    expect((await GET(req())).status).toBe(403);
    expect(analytics).not.toHaveBeenCalled();
  });

  it('gives an artist their own numbers', async () => {
    session.mockResolvedValue({ user: { id: 'artist-1', role: 'ARTIST' } });
    const res = await GET(req('?timeRange=7d'));
    expect(res.status).toBe(200);
    expect(analytics).toHaveBeenCalledWith('artist-1', '7d', expect.any(Date));
    expect((await res.json()).scope).toBe('artist');
  });

  it("refuses an artist asking for another artist's numbers", async () => {
    session.mockResolvedValue({ user: { id: 'artist-1', role: 'ARTIST' } });
    expect((await GET(req('?userId=artist-2'))).status).toBe(403);
    expect(analytics).not.toHaveBeenCalled();
  });

  it('gives admins the platform, or one artist on request', async () => {
    session.mockResolvedValue({ user: { id: 'admin-1', role: 'ADMIN' } });
    await GET(req());
    expect(analytics).toHaveBeenLastCalledWith(null, '30d', expect.any(Date));
    await GET(req('?userId=artist-2'));
    expect(analytics).toHaveBeenLastCalledWith('artist-2', '30d', expect.any(Date));
  });

  it('rejects an unknown time range', async () => {
    session.mockResolvedValue({ user: { id: 'artist-1', role: 'ARTIST' } });
    expect((await GET(req('?timeRange=5y'))).status).toBe(400);
  });
});
