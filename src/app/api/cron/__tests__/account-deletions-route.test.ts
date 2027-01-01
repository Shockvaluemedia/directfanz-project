jest.mock('next/server', () => ({
  NextResponse: {
    json: (data: unknown, init: { status?: number } = {}) => ({
      status: init.status ?? 200,
      json: async () => data,
    }),
  },
  NextRequest: class {},
}));

jest.mock('@/lib/account-deletion', () => ({ runAccountDeletions: jest.fn() }));

import { runAccountDeletions } from '@/lib/account-deletion';
import { GET } from '../account-deletions/route';

const runDeletions = runAccountDeletions as jest.Mock;
const original = process.env.CRON_SECRET;

function request(authorization?: string) {
  return { headers: { get: () => authorization ?? null } } as any;
}

beforeEach(() => {
  jest.clearAllMocks();
  runDeletions.mockResolvedValue({ closed: 1, erased: 0, blocked: 0, failed: 0 });
});

afterAll(() => {
  if (original === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = original;
});

describe('account deletion route', () => {
  it('is switched off until CRON_SECRET is set', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(request('Bearer anything'));
    expect(res.status).toBe(404);
    expect(runDeletions).not.toHaveBeenCalled();
  });

  it('refuses a wrong or missing secret', async () => {
    process.env.CRON_SECRET = 'cron-secret';
    expect((await GET(request('Bearer wrong'))).status).toBe(401);
    expect((await GET(request())).status).toBe(401);
    expect(runDeletions).not.toHaveBeenCalled();
  });

  it('runs the deletions with the right secret', async () => {
    process.env.CRON_SECRET = 'cron-secret';
    const res = await GET(request('Bearer cron-secret'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ closed: 1, failed: 0 });
  });
});
