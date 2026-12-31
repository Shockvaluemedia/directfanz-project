/** @jest-environment node */
const mockChange = jest.fn();
const mockIsAdmin = jest.fn();
jest.mock('@/lib/see/access', () => ({
  ...jest.requireActual('@/lib/see/access'),
  changeSeeAccess: (...args: unknown[]) => mockChange(...args),
}));
jest.mock('@/lib/admin-moderation', () => ({ isAdminInDatabase: () => mockIsAdmin() }));
jest.mock('@/lib/api-auth', () => ({
  withAdminApi: (_request: unknown, handler: (req: unknown) => unknown) =>
    handler({ user: { id: 'admin_1' } }),
}));

import { SeeAccessError } from '@/lib/see/access';
import { POST } from '../route';

const pause = { action: 'pause', artistId: 'art_01ARZ3NDEKTSV4RRFFQ69G5FAV' };
const call = (body: unknown) => POST({ json: async () => body } as any);

beforeEach(() => {
  jest.resetAllMocks();
  mockIsAdmin.mockResolvedValue(true);
});

it('applies a valid change as the signed-in admin', async () => {
  expect((await call(pause)).status).toBe(200);
  expect(mockChange).toHaveBeenCalledWith(pause, 'admin_1');
});

it('refuses someone who is no longer an admin, and anything malformed', async () => {
  expect((await call({ ...pause, artistId: 'rel_1' })).status).toBe(400);
  expect((await call({ ...pause, action: 'clear' })).status).toBe(400);
  expect((await call(null)).status).toBe(400);
  mockIsAdmin.mockResolvedValue(false);
  expect((await call(pause)).status).toBe(403);
  expect(mockChange).not.toHaveBeenCalled();
});

it('shows a refusal, but not internal errors', async () => {
  mockChange.mockRejectedValue(new SeeAccessError('That artist is already linked', 409));
  expect((await (await call(pause)).json()).error).toBe('That artist is already linked');
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockChange.mockRejectedValue(new Error('secret detail'));
  const failed = await call(pause);
  expect(failed.status).toBe(500);
  expect((await failed.json()).error).not.toContain('secret');
});
