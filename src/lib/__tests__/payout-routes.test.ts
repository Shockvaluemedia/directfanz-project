/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';

jest.mock('@/lib/api-auth', () => ({
  withApi: (request: object, handler: (req: object) => unknown) =>
    handler(Object.assign(request, { user: { id: 'u1' } })),
}));
jest.mock('@/lib/payout-account', () => ({
  PayoutAccountError: class extends Error {
    constructor(
      message: string,
      public status: number
    ) {
      super(message);
    }
  },
  startArtistPayouts: jest.fn(),
  startCompanyPayouts: jest.fn(),
}));

import { POST as artist } from '@/app/api/artist/stripe/onboard/route';
import { POST as company } from '@/app/api/companies/[id]/payouts/route';
import { PayoutAccountError, startArtistPayouts, startCompanyPayouts } from '@/lib/payout-account';

const request = () => new NextRequest('http://localhost/api', { method: 'POST' });
const askCompany = () => company(request(), { params: Promise.resolve({ id: 'c1' }) });

describe.each([
  ['artist', () => artist(request()), startArtistPayouts as jest.Mock, ['u1']],
  ['company', askCompany, startCompanyPayouts as jest.Mock, ['u1', 'c1']],
])('%s payout route', (_name, ask, start, args) => {
  it('answers with the link for the signed-in person', async () => {
    start.mockResolvedValue('https://connect.example.test/x');
    const response = await ask();
    expect(await response.json()).toEqual({ url: 'https://connect.example.test/x' });
    expect(start).toHaveBeenCalledWith(...args);
  });

  it('passes a refusal on and hides anything unexpected', async () => {
    start.mockRejectedValue(new PayoutAccountError('Not yours', 403));
    const refused = await ask();
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'Not yours' });

    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    start.mockRejectedValue(new Error('secret detail'));
    const failed = await ask();
    expect(failed.status).toBe(500);
    expect(JSON.stringify(await failed.json())).not.toContain('secret');
  });
});
