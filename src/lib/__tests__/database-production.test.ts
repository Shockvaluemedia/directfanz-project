import { PrismaClient } from '@prisma/client';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { ProductionDatabaseClient } from '../database-production';

jest.mock('@prisma/client', () => ({
  PrismaClient: jest.fn(() => ({ $on: jest.fn(), $disconnect: jest.fn() })),
}));

const env = process.env;
const url = 'postgresql://localhost:5432/see_test';

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  process.env = { ...env };
  delete process.env.NEXT_PHASE;
});
afterEach(() => {
  process.env = env;
  jest.useRealTimers();
});

function params() {
  return new URL((PrismaClient as unknown as jest.Mock).mock.calls[0][0].datasources.db.url).searchParams;
}

it('does not open a background health loop while Next compiles routes', () => {
  process.env.NEXT_PHASE = PHASE_PRODUCTION_BUILD;
  new ProductionDatabaseClient({ url });
  expect(jest.getTimerCount()).toBe(0);
  expect(params().get('sslmode')).toBe('require');
  for (const field of ['sslcert', 'sslkey', 'sslrootcert']) expect(params().has(field)).toBe(false);
});

it('preserves configured certificate paths and runs health checks at runtime', async () => {
  const client = new ProductionDatabaseClient({ url: url + '?sslcert=/test/ca.pem' });
  expect(params().get('sslcert')).toBe('/test/ca.pem');
  expect(params().get('sslmode')).toBe('require');
  expect(jest.getTimerCount()).toBe(1);
  await client.disconnect();
  expect(jest.getTimerCount()).toBe(0);
});
