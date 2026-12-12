import { newSeeId } from '../contracts';
import { releaseCleared } from '../eligibility';

const release = newSeeId('release');
const tenant = 'ten_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const valid = {
  see_asset_id: release,
  territory: 'US',
  effective_date: '2020-01-01',
  status: 'cleared',
};
const originalEnv = process.env;
const fetchImpl = globalThis.fetch;
const remote = jest.fn();

beforeEach(() => {
  process.env = {
    ...originalEnv,
    SEE_INTEGRATION_ENABLED: '1',
    SEE_RIGHTS_ACCESS_TOKEN: 'synthetic',
    SEE_API_ORIGIN: 'https://core.example.test',
  };
  remote.mockReset();
  globalThis.fetch = remote;
});
afterEach(() => {
  process.env = originalEnv;
  globalThis.fetch = fetchImpl;
});

it('requires a fresh tenant-scoped decision for each action', async () => {
  remote
    .mockResolvedValueOnce({ ok: true, json: async () => valid })
    .mockRejectedValueOnce(new Error('offline'));
  expect(await releaseCleared(release, tenant)).toBe(true);
  expect(await releaseCleared(release, tenant)).toBe(false);
  expect(remote).toHaveBeenCalledTimes(2);
  const [url, request] = remote.mock.calls[0];
  expect(url).toBe('https://core.example.test/rights/v1/clearances/' + release + '?territory=US');
  expect(request.headers.get('x-tenant-id')).toBe(tenant);
  expect(request.headers.get('authorization')).toBe('Bearer synthetic');
  expect(request.cache).toBe('no-store');
});

it.each([
  { status: 'pending' },
  { status: 'blocked' },
  { status: 'expired' },
  { effective_date: '2024-02-31' },
  { effective_date: '3000-01-01' },
  { territory: 'CA' },
  { see_asset_id: newSeeId('release') },
])('holds invalid or unavailable decisions %j', async change => {
  remote.mockResolvedValue({ ok: true, json: async () => ({ ...valid, ...change }) });
  expect(await releaseCleared(release, tenant)).toBe(false);
});

it.each(['SEE_INTEGRATION_ENABLED', 'SEE_RIGHTS_ACCESS_TOKEN', 'SEE_API_ORIGIN'])(
  'denies access without %s before requesting anything',
  async key => {
    delete process.env[key];
    expect(await releaseCleared(release, tenant)).toBe(false);
    expect(remote).not.toHaveBeenCalled();
  }
);
