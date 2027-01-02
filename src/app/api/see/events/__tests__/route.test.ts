jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { logger } from '@/lib/logger';
import { newSeeId, signSeeBody } from '@/lib/see/contracts';
import { prisma } from '@/lib/prisma';
import { POST } from '../route';

// Synthetic test secret only.
const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const ENV_KEYS = ['SEE_INTEGRATION_ENABLED', 'SEE_EVENT_SIGNING_SECRETS'] as const;
const saved: Record<string, string | undefined> = {};

function releasePublished(overrides: Record<string, unknown> = {}) {
  return {
    event_id: newSeeId('event'),
    type: 'release.published',
    version: 1,
    source_app: 'sonic-launchpad',
    occurred_at: new Date().toISOString(),
    payload: {
      see_release_id: newSeeId('release'),
      see_artist_id: newSeeId('artist'),
      title: 'Synthetic Release',
      release_type: 'single',
      release_date: '2026-01-02',
      see_recording_ids: [newSeeId('recording')],
    },
    ...overrides,
  };
}

async function post(body: string, signature?: string | null) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const sig = signature === undefined ? await signSeeBody(SECRET, body) : signature;
  if (sig !== null) headers['see-signature'] = sig;
  const res = await POST(
    new Request('http://localhost/api/see/events', { method: 'POST', headers, body })
  );
  return { status: res.status, body: await res.json() };
}

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});

let artistMapping: { enabled: boolean; localArtistId: string; tenantRef: string } | null;

beforeEach(() => {
  jest.clearAllMocks();
  artistMapping = { enabled: true, localArtistId: 'local', tenantRef: 'ten_approved' };
  let committed = new Map<string, { bodyHash: string }>();
  (prisma.$transaction as jest.Mock).mockImplementation(async run => {
    const staged = new Map(committed);
    const result = await run({
      see_event_inbox: {
        createMany({ data }: { data: { eventId: string; bodyHash: string } }) {
          if (staged.has(data.eventId)) return { count: 0 };
          staged.set(data.eventId, data);
          return { count: 1 };
        },
        findUniqueOrThrow: ({ where }: { where: { eventId: string } }) => staged.get(where.eventId),
      },
      see_artists: {
        findUnique: () => artistMapping,
      },
      see_releases: { createMany: () => ({ count: 1 }) },
      drops: { create: jest.fn() },
    });
    committed = staged;
    return result;
  });
  process.env.SEE_INTEGRATION_ENABLED = 'true';
  process.env.SEE_EVENT_SIGNING_SECRETS = SECRET;
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('POST /api/see/events', () => {
  it('answers 404 like a missing route when the flag is off', async () => {
    for (const value of [undefined, '', 'false', 'TRUE', 'yes', '0']) {
      if (value === undefined) delete process.env.SEE_INTEGRATION_ENABLED;
      else process.env.SEE_INTEGRATION_ENABLED = value;
      const res = await post(JSON.stringify(releasePublished()));
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Not found' });
    }
  });

  it('answers 503 when enabled without a valid secret', async () => {
    process.env.SEE_EVENT_SIGNING_SECRETS = 'too-short, also-short';
    expect((await post(JSON.stringify(releasePublished()))).status).toBe(503);
    delete process.env.SEE_EVENT_SIGNING_SECRETS;
    expect((await post(JSON.stringify(releasePublished()))).status).toBe(503);
  });

  it('refuses a missing, malformed or wrong signature with 401', async () => {
    const body = JSON.stringify(releasePublished());
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, 'nonsense')).status).toBe(401);
    const wrong = await signSeeBody('another-secret-0123456789abcdef0123456789', body);
    expect((await post(body, wrong)).status).toBe(401);
    const stale = await signSeeBody(SECRET, body, Math.floor(Date.now() / 1000) - 3600);
    expect((await post(body, stale)).status).toBe(401);
    const tampered = await signSeeBody(SECRET, body);
    expect((await post(body.replace('Synthetic', 'Changed'), tampered)).status).toBe(401);
  });

  it('accepts any configured secret, for rotation', async () => {
    const next = 'next-secret-0123456789abcdef0123456789abcd';
    process.env.SEE_EVENT_SIGNING_SECRETS = `${next},${SECRET}`;
    expect((await post(JSON.stringify(releasePublished()))).status).toBe(202);
  });

  it('refuses a body over 64 KB with 413, even without a content-length', async () => {
    const big = JSON.stringify({ ...releasePublished(), pad: 'x'.repeat(70 * 1024) });
    expect((await post(big)).status).toBe(413);
    // A streamed body with no content-length is cut off as soon as it passes the limit.
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(new TextEncoder().encode('x'.repeat(16 * 1024)));
      },
    });
    const streamed = {
      headers: new Map<string, string>(),
      body: stream,
      text: async () => {
        throw new Error('text() must not be used for a streamed body');
      },
    } as unknown as Request;
    const res = await POST(streamed);
    expect(pulled).toBeLessThan(10);
    expect(res.status).toBe(413);
  });

  it('refuses invalid JSON and invalid events with 422 and reasons', async () => {
    const notJson = await post('{not json');
    expect(notJson.status).toBe(422);
    expect(notJson.body.reasons).toEqual(['Body must be JSON.']);

    const badPayload = releasePublished();
    (badPayload.payload as Record<string, unknown>).release_type = 'mixtape';
    const res = await post(JSON.stringify(badPayload));
    expect(res.status).toBe(422);
    expect(res.body.reasons.join(' ')).toMatch(/release_type/);

    // Wrong producer: DirectFanz may not be the source of release.published.
    const wrongProducer = await post(
      JSON.stringify(releasePublished({ source_app: 'directfanz' }))
    );
    expect(wrongProducer.status).toBe(422);
  });

  it('refuses a valid event DirectFanz does not consume with 422', async () => {
    const totals = {
      event_id: newSeeId('event'),
      type: 'sale.period_totals',
      version: 1,
      source_app: 'sonic-launchpad',
      occurred_at: new Date().toISOString(),
      payload: {
        see_asset_id: newSeeId('release'),
        period_start: '2026-01-01',
        period_end: '2026-01-31',
        units: 3,
        gross_minor: 300,
        fees_minor: 30,
        net_minor: 270,
        currency: 'USD',
      },
    };
    const res = await post(JSON.stringify(totals));
    expect(res.status).toBe(422);
    expect(res.body.reasons[0]).toMatch(/does not consume sale\.period_totals v1/);
  });

  it('accepts release.published and clearance.changed with 202 and logs only IDs', async () => {
    const release = releasePublished();
    const res = await post(JSON.stringify(release));
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ received: true, event_id: release.event_id });

    const clearance = {
      event_id: newSeeId('event'),
      type: 'clearance.changed',
      version: 1,
      source_app: 'sonic-rights',
      occurred_at: new Date().toISOString(),
      payload: {
        see_asset_id: newSeeId('recording'),
        territory: 'US',
        status: 'cleared',
        effective_date: '2026-01-02',
      },
    };
    expect((await post(JSON.stringify(clearance))).status).toBe(202);

    const info = logger.info as jest.Mock;
    expect(info).toHaveBeenCalledTimes(2);
    for (const [, context] of info.mock.calls) {
      for (const key of Object.keys(context)) {
        expect(key).toMatch(/^see_/);
      }
      const values = JSON.stringify(context);
      expect(values).not.toContain('Synthetic Release');
      expect(values).not.toContain('"US"');
      expect(values).not.toContain('cleared');
    }
  });

  it('acknowledges a duplicate event_id with 200 without handling it again', async () => {
    const body = JSON.stringify(releasePublished());
    expect((await post(body)).status).toBe(202);
    const again = await post(body);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ received: true, duplicate: true, event_id: expect.any(String) });
    expect(logger.info as jest.Mock).toHaveBeenCalledTimes(1);
  });

  it('rejects event id reuse with changed content and unsupported releases', async () => {
    const event = releasePublished();
    expect((await post(JSON.stringify(event))).status).toBe(202);
    event.payload.title = 'Changed';
    expect((await post(JSON.stringify(event))).status).toBe(409);
    const album = releasePublished();
    album.payload.release_type = 'album';
    expect((await post(JSON.stringify(album))).status).toBe(409);
  });

  it('refuses a mismatched tenant without reserving the event ID', async () => {
    const event = releasePublished();
    const tenant_ref = 'ten_01ARZ3NDEKTSV4RRFFQ69G5FAV';
    expect((await post(JSON.stringify({ ...event, tenant_ref }))).status).toBe(409);
    expect((await post(JSON.stringify(event))).status).toBe(202);
  });

  it('asks for redelivery (503) until the artist mapping is approved, without reserving the ID', async () => {
    artistMapping = null;
    const body = JSON.stringify(releasePublished());
    const res = await POST(
      new Request('http://localhost/api/see/events', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'see-signature': await signSeeBody(SECRET, body) },
        body,
      })
    );
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('300');
    artistMapping = { enabled: true, localArtistId: 'local', tenantRef: 'ten_approved' };
    expect((await post(body)).status).toBe(202);
  });

  it('answers 500 when a handler fails and lets the event be redelivered', async () => {
    (logger.info as jest.Mock).mockImplementationOnce(() => {
      throw new Error('synthetic handler failure');
    });
    const body = JSON.stringify(releasePublished());
    expect((await post(body)).status).toBe(500);
    expect((await post(body)).status).toBe(202);
  });
});
