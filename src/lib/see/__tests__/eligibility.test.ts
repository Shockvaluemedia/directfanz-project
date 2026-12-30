import { prisma } from '@/lib/prisma';
import { newSeeId } from '../contracts';
import {
  canSellRelease,
  readReleaseClearance,
  releaseCleared,
  releaseOnHold,
} from '../eligibility';

const db = prisma as unknown as {
  see_releases: { findUnique: jest.Mock };
  content: { findFirst: jest.Mock };
};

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

it('separates "not cleared" from "could not read the decision"', async () => {
  remote
    .mockResolvedValueOnce({ ok: true, json: async () => ({ ...valid, status: 'blocked' }) })
    .mockRejectedValueOnce(new Error('offline'));
  expect(await readReleaseClearance(release, tenant)).toBe(false);
  expect(await readReleaseClearance(release, tenant)).toBeNull();
  delete process.env.SEE_RIGHTS_ACCESS_TOKEN;
  expect(await readReleaseClearance(release, tenant)).toBeNull();
});

describe('canSellRelease', () => {
  const recording = newSeeId('recording');
  const mapped = {
    tenantRef: tenant,
    recordingId: recording,
    artist: { enabled: true, localArtistId: 'artist-1' },
    drop: {
      id: 'drop-1',
      status: 'PUBLISHED',
      drop_content: [{ contentId: 'audio-1' }],
    },
  };

  beforeEach(() => {
    process.env.SEE_CHECKOUT_ENABLED = '1';
    db.see_releases.findUnique.mockClear();
    db.content.findFirst.mockClear();
    db.see_releases.findUnique.mockResolvedValue(mapped);
    db.content.findFirst.mockResolvedValue({ id: 'audio-1' });
    remote.mockResolvedValue({ ok: true, json: async () => valid });
  });

  it('allows a published private recording only when the current decision is cleared', async () => {
    expect(await canSellRelease(release, 'artist-1', 'drop-1')).toBe(true);
    expect(db.content.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'audio-1',
          artistId: 'artist-1',
          type: 'AUDIO',
          visibility: 'PRIVATE',
          status: 'PUBLISHED',
        }),
      })
    );
  });

  it('blocks the sale when checkout is off, before asking Rights', async () => {
    delete process.env.SEE_CHECKOUT_ENABLED;
    expect(await canSellRelease(release, 'artist-1', 'drop-1')).toBe(false);
    expect(remote).not.toHaveBeenCalled();
    expect(db.see_releases.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ['a disabled artist mapping', { artist: { enabled: false, localArtistId: 'artist-1' } }],
    ['another artist', { artist: { enabled: true, localArtistId: 'artist-2' } }],
    ['a different drop', { drop: { ...mapped.drop, id: 'drop-2' } }],
    ['a draft offer', { drop: { ...mapped.drop, status: 'DRAFT' } }],
    [
      'more than one file',
      { drop: { ...mapped.drop, drop_content: [{ contentId: 'a' }, { contentId: 'b' }] } },
    ],
  ])('blocks %s', async (_label, change) => {
    db.see_releases.findUnique.mockResolvedValue({ ...mapped, ...change });
    expect(await canSellRelease(release, 'artist-1', 'drop-1')).toBe(false);
    expect(remote).not.toHaveBeenCalled();
  });

  it('blocks a missing, public or unpublished file and a blocked decision', async () => {
    db.content.findFirst.mockResolvedValueOnce(null);
    expect(await canSellRelease(release, 'artist-1', 'drop-1')).toBe(false);

    remote.mockResolvedValue({ ok: true, json: async () => ({ ...valid, status: 'blocked' }) });
    expect(await canSellRelease(release, 'artist-1', 'drop-1')).toBe(false);
  });

  it('requires the mapped recording when the artist attaches media', async () => {
    expect(
      await canSellRelease(release, 'artist-1', 'drop-1', {
        contentIds: ['audio-1'],
        recordingId: newSeeId('recording'),
      })
    ).toBe(false);
    expect(
      await canSellRelease(release, 'artist-1', 'drop-1', {
        contentIds: ['audio-1'],
        recordingId: recording,
      })
    ).toBe(true);
  });
});

it('pauses delivery of a sold release unless Rights reports it cleared', async () => {
  const sold = { releaseId: release, tenantRef: tenant };
  expect(await releaseOnHold(null)).toBe(false);
  expect(remote).not.toHaveBeenCalled();
  remote.mockResolvedValueOnce({ ok: true, json: async () => valid });
  expect(await releaseOnHold(sold)).toBe(false);
  remote.mockResolvedValueOnce({ ok: true, json: async () => ({ ...valid, status: 'pending' }) });
  expect(await releaseOnHold(sold)).toBe(true);
  remote.mockRejectedValueOnce(new Error('offline'));
  expect(await releaseOnHold(sold)).toBe(true);
});

it('shares one running delivery check per tenant and release, and asks again next time', async () => {
  const sold = { releaseId: release, tenantRef: tenant };
  const other = { releaseId: release, tenantRef: 'ten_01ARZ3NDEKTSV4RRFFQ69G5FAW' };
  remote.mockResolvedValue({ ok: true, json: async () => valid });
  expect(await Promise.all([sold, sold, sold, other].map(releaseOnHold))).toEqual([
    false,
    false,
    false,
    false,
  ]);
  expect(remote).toHaveBeenCalledTimes(2);
  remote.mockResolvedValue({ ok: true, json: async () => ({ ...valid, status: 'pending' }) });
  expect(await releaseOnHold(sold)).toBe(true);
  expect(remote).toHaveBeenCalledTimes(3);
});

it('limits a flood of delivery checks per release and applies a hold within five seconds', async () => {
  const flooded = { releaseId: newSeeId('release'), tenantRef: tenant };
  const clock = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  try {
    const answer = (status: string) => ({
      ok: true,
      json: async () => ({ ...valid, see_asset_id: flooded.releaseId, status }),
    });
    remote.mockResolvedValue(answer('cleared'));
    for (let i = 0; i < 200; i++) expect(await releaseOnHold(flooded)).toBe(false);
    expect(remote).toHaveBeenCalledTimes(30);

    remote.mockResolvedValue(answer('blocked'));
    clock.mockReturnValue(1_800_000_004_999);
    expect(await releaseOnHold(flooded)).toBe(false);
    clock.mockReturnValue(1_800_000_005_000);
    for (let i = 0; i < 200; i++) expect(await releaseOnHold(flooded)).toBe(true);
    expect(remote).toHaveBeenCalledTimes(31);

    // Other releases keep their own budget, and a new window starts fresh.
    await releaseOnHold({ ...flooded, releaseId: release });
    expect(remote).toHaveBeenCalledTimes(32);
    clock.mockReturnValue(1_800_000_010_000);
    await releaseOnHold(flooded);
    expect(remote).toHaveBeenCalledTimes(33);
  } finally {
    clock.mockRestore();
  }
});
