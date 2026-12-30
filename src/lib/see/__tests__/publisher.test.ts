jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { newSeeId, validateSeeEvent, verifySeeSignature } from '../contracts';
import { publishSeeEvent } from '../publisher';

// Synthetic test values only.
const SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
const API = 'https://see-api.example.test';
const ENV_KEYS = ['SEE_INTEGRATION_ENABLED', 'SEE_EVENT_SIGNING_SECRETS', 'SEE_API_ORIGIN'] as const;
const saved: Record<string, string | undefined> = {};

const TENANT = `ten_${newSeeId('event').slice(4)}`;

const totals = () => ({
  see_asset_id: newSeeId('release'),
  period_start: '2026-01-01',
  period_end: '2026-01-31',
  units: 2,
  gross_minor: 2000,
  fees_minor: 200,
  net_minor: 1800,
  currency: 'USD',
});

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});

beforeEach(() => {
  process.env.SEE_INTEGRATION_ENABLED = 'true';
  process.env.SEE_EVENT_SIGNING_SECRETS = SECRET;
  process.env.SEE_API_ORIGIN = API;
});

afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('publishSeeEvent', () => {
  it('sends nothing when the flag is off or config is missing', async () => {
    const fetchImpl = jest.fn();
    const cases: Array<() => void> = [
      () => delete process.env.SEE_INTEGRATION_ENABLED,
      () => (process.env.SEE_INTEGRATION_ENABLED = 'false'),
      () => delete process.env.SEE_EVENT_SIGNING_SECRETS,
      () => (process.env.SEE_EVENT_SIGNING_SECRETS = 'short'),
      () => delete process.env.SEE_API_ORIGIN,
      () => (process.env.SEE_API_ORIGIN = 'http://not-https.example.test'),
    ];
    for (const apply of cases) {
      process.env.SEE_INTEGRATION_ENABLED = 'true';
      process.env.SEE_EVENT_SIGNING_SECRETS = SECRET;
      process.env.SEE_API_ORIGIN = API;
      apply();
      const result = await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl });
      expect(result).toEqual({ sent: false, reason: 'disabled' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('POSTs a signed, valid envelope to the SEE API events ingest path', async () => {
    const fetchImpl = jest.fn(async (_url: unknown, init?: RequestInit) => ({
      ok: true, status: 202,
      json: async () => ({ event_id: JSON.parse(String(init?.body)).event_id, received: true }),
    }) as Response);
    const result = await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl, tenantRef: TENANT });
    expect(result.sent).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${API}/events/v1`);
    expect(init.method).toBe('POST');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeDefined();
    const headers = init.headers as Record<string, string>;
    const body = init.body as string;
    expect(await verifySeeSignature(SECRET, body, headers['see-signature'])).toBe(true);

    const envelope = JSON.parse(body);
    expect(validateSeeEvent(envelope).ok).toBe(true);
    expect(envelope.source_app).toBe('directfanz');
    expect(envelope.type).toBe('sale.period_totals');
    expect(envelope.tenant_ref).toBe(TENANT);
    expect(result).toEqual({ sent: true, event_id: envelope.event_id });
  });

  it.each(['empty', 'mismatch', 'refused', 'ambiguous', 'malformed'])('keeps %s gateway receipts unconfirmed', async reason => {
    const fetchImpl = jest.fn(async (_url: unknown, init?: RequestInit) => ({
      ok: true, status: 202,
      json: async () => {
        if (reason === 'empty') return null;
        if (reason === 'malformed') throw new SyntaxError('missing response');
        return {
          event_id: reason === 'mismatch' ? newSeeId('event') : JSON.parse(String(init?.body)).event_id,
          received: reason !== 'refused',
          duplicate: reason === 'ambiguous',
        };
      },
    }) as Response);
    expect(await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl, tenantRef: TENANT }))
      .toEqual({ sent: false, reason: 'invalid_receipt' });
  });

  it('refuses to send events for Sonic Rights without a tenant reference', async () => {
    const fetchImpl = jest.fn(async () => ({ ok: true, status: 202 }) as Response);
    expect(await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl })).toEqual({
      sent: false,
      reason: 'tenant_ref_required',
    });
    const bad = await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl, tenantRef: 'ten_bad' });
    expect(bad.sent).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('signs with the first secret', async () => {
    const second = 'second-secret-0123456789abcdef0123456789ab';
    process.env.SEE_EVENT_SIGNING_SECRETS = `${SECRET},${second}`;
    const fetchImpl = jest.fn(async () => ({ ok: true, status: 202 }) as Response);
    await publishSeeEvent('artist.linked@1', { see_artist_id: newSeeId('artist'), local_id: 'artist_123' }, { fetchImpl });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const sig = (init.headers as Record<string, string>)['see-signature'];
    expect(await verifySeeSignature(SECRET, init.body as string, sig)).toBe(true);
    expect(await verifySeeSignature(second, init.body as string, sig)).toBe(false);
  });

  it('reports refusals, network errors and invalid payloads without throwing', async () => {
    const refused = jest.fn(async () => ({ ok: false, status: 401 }) as Response);
    expect(await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl: refused, tenantRef: TENANT })).toEqual({
      sent: false,
      reason: 'http_401',
    });

    const broken = jest.fn(async () => {
      throw new Error('synthetic network failure');
    });
    expect(await publishSeeEvent('sale.period_totals@1', totals(), { fetchImpl: broken, tenantRef: TENANT })).toEqual({
      sent: false,
      reason: 'network_error',
    });

    const fetchImpl = jest.fn();
    const bad = { ...totals(), net_minor: 1 };
    const result = await publishSeeEvent('sale.period_totals@1', bad, { fetchImpl, tenantRef: TENANT });
    expect(result.sent).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('times out a slow request', async () => {
    const hang = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const result = await publishSeeEvent('sale.period_totals@1', totals(), {
      fetchImpl: hang as unknown as typeof fetch,
      timeoutMs: 20,
      tenantRef: TENANT,
    });
    expect(result).toEqual({ sent: false, reason: 'timeout' });
  });
});
