/**
 * Sign-in rate limit and account lockout (src/lib/login-guard.ts).
 */
jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), securityEvent: jest.fn() },
}));

import {
  LOGIN_LIMITS,
  LoginGuard,
  MemoryLoginGuardStore,
  RedisLoginGuardStore,
  clientIpFromHeaders,
  loginBlockedMessage,
} from '@/lib/login-guard';
import { logger } from '@/lib/logger';
import { createHash } from 'crypto';

const ipKey = (ip: string) =>
  `login:fail:ip:${createHash('sha256').update(ip).digest('hex').slice(0, 32)}`;

/**
 * In-memory stand-in for the ioredis calls the Redis store makes. `eval` routes
 * each of the store's scripts to a jest.fn (incr, zadd, zcard), so tests can
 * fail one kind of write; `down` makes every call fail, like an outage.
 */
function fakeRedis(now: () => number) {
  const data = new Map<string, { value: string; expiresAt: number | null }>();
  const zsets = new Map<string, Map<string, number>>();
  const state = { down: null as Error | null };
  const up = () => {
    if (state.down) throw state.down;
  };
  const live = (key: string) => {
    const entry = data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };
  const liveMembers = (key: string) => {
    const members = zsets.get(key) ?? new Map<string, number>();
    for (const [member, expiresAt] of members) if (expiresAt <= now()) members.delete(member);
    return members;
  };
  const fake = {
    data,
    zsets,
    state,
    /** The INCR_SCRIPT: create with a window if missing, then increment. */
    incr: jest.fn(async (key: string, ttl: number) => {
      const entry = live(key);
      const value = entry ? Number(entry.value) + 1 : 1;
      data.set(key, { value: String(value), expiresAt: entry?.expiresAt ?? now() + ttl * 1000 });
      return value;
    }),
    /** The RESERVE_SCRIPT: prune, add, count. */
    zadd: jest.fn(async (key: string, id: string, ttl: number) => {
      const members = liveMembers(key);
      members.set(id, now() + ttl * 1000);
      zsets.set(key, members);
      return members.size;
    }),
    /** The COUNT_RESERVATIONS_SCRIPT. */
    zcard: jest.fn(async (key: string) => liveMembers(key).size),
    eval: jest.fn(async (script: string, _numKeys: number, key: string, ...args: string[]) => {
      up();
      if (script.includes('ZADD')) return fake.zadd(key, args[0], Number(args[1]));
      if (script.includes('ZCARD')) return fake.zcard(key);
      return fake.incr(key, Number(args[0]));
    }),
    zrem: jest.fn(async (key: string, id: string) => {
      up();
      const members = zsets.get(key);
      const removed = members?.delete(id) ? 1 : 0;
      if (members && members.size === 0) zsets.delete(key);
      return removed;
    }),
    ttl: jest.fn(async (key: string) => {
      up();
      const entry = live(key);
      if (!entry) return -2;
      if (entry.expiresAt === null) return -1;
      return Math.ceil((entry.expiresAt - now()) / 1000);
    }),
    get: jest.fn(async (key: string) => {
      up();
      return live(key)?.value ?? null;
    }),
    set: jest.fn(async (key: string, value: string, _ex: 'EX', seconds: number) => {
      up();
      data.set(key, { value, expiresAt: now() + seconds * 1000 });
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => {
      up();
      keys.forEach(key => data.delete(key));
      return keys.length;
    }),
  };
  return fake;
}

describe('login guard', () => {
  let clock: number;
  const now = () => clock;
  let guard: LoginGuard;

  beforeEach(() => {
    clock = 1_700_000_000_000;
    guard = new LoginGuard(null, new MemoryLoginGuardStore(now));
    jest.clearAllMocks();
  });

  const failTimes = async (n: number, email: string, ip: string | null = '203.0.113.7') => {
    for (let i = 0; i < n; i++) await guard.recordFailure(email, ip);
  };

  it('allows a fresh address', async () => {
    await expect(guard.check('fan@example.com', '203.0.113.7')).resolves.toEqual({ allowed: true });
  });

  it('locks an address after five wrong passwords, for fifteen minutes', async () => {
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1, 'fan@example.com');
    await expect(guard.check('fan@example.com')).resolves.toEqual({ allowed: true });

    await expect(guard.recordFailure('fan@example.com', '203.0.113.7')).resolves.toBe(true);
    const locked = await guard.check('fan@example.com');
    expect(locked).toEqual({
      allowed: false,
      reason: 'account_locked',
      retryAfterSeconds: LOGIN_LIMITS.LOCK_SECONDS,
    });
    expect(logger.securityEvent).toHaveBeenCalledTimes(1);

    clock += LOGIN_LIMITS.LOCK_SECONDS * 1000;
    await expect(guard.check('fan@example.com')).resolves.toEqual({ allowed: true });
  });

  it('locks from any IP, so rotating IPs does not get around it', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) {
      await guard.recordFailure('fan@example.com', `198.51.100.${i}`);
    }
    await expect(guard.check('fan@example.com', '192.0.2.99')).resolves.toMatchObject({
      allowed: false,
      reason: 'account_locked',
    });
  });

  it('treats the address case- and space-insensitively', async () => {
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES, ' Fan@Example.com ');
    await expect(guard.check('fan@example.com')).resolves.toMatchObject({ allowed: false });
  });

  it('counts unknown addresses the same way, so a lockout reveals nothing', async () => {
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES, 'nobody@example.com');
    await expect(guard.check('nobody@example.com')).resolves.toMatchObject({
      reason: 'account_locked',
    });
  });

  it('clears the failure count after a correct password', async () => {
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1, 'fan@example.com');
    await guard.recordSuccess('fan@example.com');
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1, 'fan@example.com');
    await expect(guard.check('fan@example.com')).resolves.toEqual({ allowed: true });
  });

  it('lets old failures age out of the window', async () => {
    await failTimes(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1, 'fan@example.com');
    clock += LOGIN_LIMITS.ACCOUNT_WINDOW_SECONDS * 1000;
    await failTimes(1, 'fan@example.com');
    await expect(guard.check('fan@example.com')).resolves.toEqual({ allowed: true });
  });

  it('limits one IP spraying many addresses', async () => {
    for (let i = 0; i < LOGIN_LIMITS.IP_MAX_FAILURES; i++) {
      await guard.recordFailure(`user${i}@example.com`, '203.0.113.7');
    }
    await expect(guard.check('someone-new@example.com', '203.0.113.7')).resolves.toMatchObject({
      allowed: false,
      reason: 'ip_limited',
    });
    // Another client is unaffected.
    await expect(guard.check('someone-new@example.com', '192.0.2.1')).resolves.toEqual({
      allowed: true,
    });
  });

  it('evicts expired entries for addresses that never come back', async () => {
    const store = new MemoryLoginGuardStore(now);
    const sweepingGuard = new LoginGuard(null, store);
    for (let i = 0; i < 50; i++) {
      await sweepingGuard.recordFailure(`one-off-${i}@example.com`, null);
    }
    expect(store.size).toBe(50);

    clock += (LOGIN_LIMITS.ACCOUNT_WINDOW_SECONDS + 1) * 1000;
    await sweepingGuard.recordFailure('new@example.com', null);
    expect(store.size).toBe(1);
  });

  /** begin() for an attempt the test expects to be admitted; returns its reservation. */
  const admit = async (g: LoginGuard, email = 'fan@example.com', ip: string | null = null) => {
    const result = await g.begin(email, ip);
    expect(result.allowed).toBe(true);
    return result.allowed ? result.reservation : undefined;
  };

  it('lets only five concurrent attempts reach password checking', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => guard.begin('fan@example.com', null))
    );
    const admitted = results.filter(r => r.allowed);
    expect(admitted).toHaveLength(LOGIN_LIMITS.ACCOUNT_MAX_FAILURES);

    for (const r of admitted) {
      await guard.recordFailure('fan@example.com', null, {
        reservation: r.allowed ? r.reservation : undefined,
      });
    }
    await expect(guard.check('fan@example.com')).resolves.toMatchObject({
      allowed: false,
      reason: 'account_locked',
    });
  });

  it('does not lock on one wrong password while other attempts are in flight', async () => {
    const reservations = [];
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) reservations.push(await admit(guard));
    await expect(
      guard.recordFailure('fan@example.com', null, { reservation: reservations[0] })
    ).resolves.toBe(false);
    for (const reservation of reservations.slice(1)) {
      await guard.recordSuccess('fan@example.com', { reservation });
    }
    await expect(guard.check('fan@example.com')).resolves.toEqual({ allowed: true });
    await admit(guard);
  });

  it('releases an unsettled reservation after a minute', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) await admit(guard);
    await expect(guard.begin('fan@example.com', null)).resolves.toMatchObject({ allowed: false });
    clock += 61_000;
    await admit(guard);
  });

  it('counts a reserved attempt once and clears it on success', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
      const reservation = await admit(guard);
      await guard.recordFailure('fan@example.com', null, { reservation });
    }
    await guard.recordSuccess('fan@example.com', { reservation: await admit(guard) });
    const reservation = await admit(guard);
    await expect(guard.recordFailure('fan@example.com', null, { reservation })).resolves.toBe(false);
  });

  it('never frees a slot before the failure that held it is counted', async () => {
    const store = new MemoryLoginGuardStore(now);
    const racyGuard = new LoginGuard(null, store);
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
      const reservation = await admit(racyGuard);
      await racyGuard.recordFailure('fan@example.com', null, { reservation });
    }
    const fifth = await admit(racyGuard);

    // While the fifth failure is being written, another sign-in arrives.
    let raced: unknown;
    const incr = store.incr.bind(store);
    store.incr = async (key: string, ttl: number) => {
      if (key.startsWith('login:fail:acct:') && raced === undefined) {
        raced = await racyGuard.begin('fan@example.com', null);
      }
      return incr(key, ttl);
    };
    await racyGuard.recordFailure('fan@example.com', null, { reservation: fifth });
    store.incr = incr;

    expect(raced).toMatchObject({ allowed: false, reason: 'account_locked' });
    await expect(racyGuard.check('fan@example.com')).resolves.toMatchObject({ allowed: false });
  });

  it('cancel() frees a slot without counting a failure, and settles only once', async () => {
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
      const reservation = await admit(guard);
      await guard.recordFailure('fan@example.com', null, { reservation });
    }
    const errored = await admit(guard);
    await guard.cancel('fan@example.com', errored);
    await guard.cancel('fan@example.com', errored);
    // Four failures stand; the cancelled attempt added none.
    const last = await admit(guard);
    await expect(guard.recordFailure('fan@example.com', null, { reservation: last })).resolves.toBe(true);

    // Settling an already-settled reservation again must not free another slot.
    const fresh = new LoginGuard(null, new MemoryLoginGuardStore(now));
    const first = await admit(fresh);
    await fresh.recordSuccess('fan@example.com', { reservation: first });
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) await admit(fresh);
    await fresh.cancel('fan@example.com', first);
    await expect(fresh.begin('fan@example.com', null)).resolves.toMatchObject({ allowed: false });
  });

  it('a release after its reservation expired cannot free a newer attempt', async () => {
    const stale = await admit(guard);
    clock += 61_000; // the stale request outlives its reservation
    for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) await admit(guard);
    await guard.recordSuccess('fan@example.com', { reservation: stale });
    await expect(guard.begin('fan@example.com', null)).resolves.toMatchObject({ allowed: false });
  });

  describe('with Redis', () => {
    it('adds IP failures from an outage to the Redis count', async () => {
      const redis = fakeRedis(now);
      const local = new MemoryLoginGuardStore(now);
      const recoveredGuard = new LoginGuard(new RedisLoginGuardStore(redis as any), local);
      const half = LOGIN_LIMITS.IP_MAX_FAILURES / 2;
      for (let i = 0; i < half; i++) await local.incr(ipKey('203.0.113.7'), LOGIN_LIMITS.IP_WINDOW_SECONDS);
      for (let i = 0; i < half; i++) {
        await redis.incr(ipKey('203.0.113.7'), LOGIN_LIMITS.IP_WINDOW_SECONDS);
      }
      await expect(recoveredGuard.begin('someone@example.com', '203.0.113.7')).resolves.toMatchObject({
        allowed: false,
        reason: 'ip_limited',
      });
    });

    it('keeps failures counted during an outage in the budget after Redis recovers', async () => {
      const redis = fakeRedis(now);
      const outage = new Error('connection refused');
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      redis.state.down = outage;
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
        const reservation = await admit(flakyGuard);
        await flakyGuard.recordFailure('fan@example.com', null, { reservation });
      }
      redis.state.down = null;

      const reservation = await admit(flakyGuard);
      await expect(
        flakyGuard.recordFailure('fan@example.com', null, { reservation })
      ).resolves.toBe(true);
      await expect(flakyGuard.begin('fan@example.com', null)).resolves.toMatchObject({
        allowed: false,
        reason: 'account_locked',
      });
    });

    it('leaves no Redis reservation behind when the in-process store refuses', async () => {
      const redis = fakeRedis(now);
      const local = new MemoryLoginGuardStore(now);
      const recoveredGuard = new LoginGuard(new RedisLoginGuardStore(redis as any), local);
      // An IP limit counted in-process during an earlier Redis outage.
      for (let i = 0; i < LOGIN_LIMITS.IP_MAX_FAILURES; i++) {
        await local.incr(ipKey('203.0.113.7'), LOGIN_LIMITS.IP_WINDOW_SECONDS);
      }
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES + 2; i++) {
        await expect(recoveredGuard.begin('fan@example.com', '203.0.113.7')).resolves.toMatchObject({
          allowed: false,
          reason: 'ip_limited',
        });
      }
      expect(redis.zsets.size).toBe(0);
      await admit(recoveredGuard, 'fan@example.com', '198.51.100.9');
    });

    it('releases a reservation in the store that admitted it when Redis flaps', async () => {
      const redis = fakeRedis(now);
      const outage = new Error('connection refused');
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );

      redis.state.down = outage;
      const reservations = [];
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) reservations.push(await admit(flakyGuard));
      redis.state.down = null;
      for (const reservation of reservations) {
        await flakyGuard.recordSuccess('fan@example.com', { reservation });
      }
      redis.state.down = outage;
      await admit(flakyGuard);
    });

    it('counts attempts still running from an outage after Redis recovers', async () => {
      const redis = fakeRedis(now);
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      redis.state.down = new Error('connection refused');
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) await admit(flakyGuard);
      redis.state.down = null;
      await expect(flakyGuard.begin('fan@example.com', null)).resolves.toMatchObject({
        allowed: false,
      });
    });

    it('never counts one failure twice when a Redis write fails part-way', async () => {
      const redis = fakeRedis(now);
      const partialGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      // The increment script is atomic: either it applied (no fallback) or it
      // threw before changing anything (fallback counts it once).
      redis.incr.mockRejectedValue(new Error('NOPERM'));
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 2; i++) {
        const reservation = await admit(partialGuard);
        await partialGuard.recordFailure('fan@example.com', null, { reservation });
      }
      expect([...redis.data.keys()].some(key => key.startsWith('login:fail:acct:'))).toBe(false);
      await admit(partialGuard);
    });

    it('releases a Redis reservation when admission falls back part-way', async () => {
      const redis = fakeRedis(now);
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      const get = redis.get.getMockImplementation()!;
      redis.get.mockRejectedValue(new Error('connection reset'));
      const reservations = [];
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) reservations.push(await admit(flakyGuard));
      redis.get.mockImplementation(get);
      for (const reservation of reservations) {
        await flakyGuard.recordSuccess('fan@example.com', { reservation });
      }
      expect(redis.zsets.size).toBe(0);
      await admit(flakyGuard);
    });

    it('counts an IP failure once when only the account increment fails', async () => {
      const redis = fakeRedis(now);
      const partialGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      const incr = redis.incr.getMockImplementation()!;
      redis.incr.mockImplementation(async (key: string, ttl: number) => {
        if (key.startsWith('login:fail:acct:')) throw new Error('NOPERM');
        return incr(key, ttl);
      });
      const half = LOGIN_LIMITS.IP_MAX_FAILURES / 2;
      for (let i = 0; i < half; i++) {
        await partialGuard.recordFailure(`fan${i}@example.com`, '203.0.113.7');
      }
      await admit(partialGuard, 'other@example.com', '203.0.113.7');
    });

    it('does not resurrect Redis failures a successful sign-in could not clear', async () => {
      const redis = fakeRedis(now);
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
        const reservation = await admit(flakyGuard);
        await flakyGuard.recordFailure('fan@example.com', null, { reservation });
      }
      const del = redis.del.getMockImplementation()!;
      redis.del.mockRejectedValue(new Error('connection reset'));
      await flakyGuard.recordSuccess('fan@example.com', { reservation: await admit(flakyGuard) });
      redis.del.mockImplementation(del);

      const reservation = await admit(flakyGuard);
      await expect(
        flakyGuard.recordFailure('fan@example.com', null, { reservation })
      ).resolves.toBe(false);
      await admit(flakyGuard);
    });

    it('reserves and releases in-flight attempts with one atomic Redis call', async () => {
      const redis = fakeRedis(now);
      const redisGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );
      const reservations = [];
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) reservations.push(await admit(redisGuard));
      await expect(redisGuard.begin('fan@example.com', null)).resolves.toMatchObject({ allowed: false });
      for (const reservation of reservations) {
        await redisGuard.recordSuccess('fan@example.com', { reservation });
      }
      expect(redis.eval).toHaveBeenCalled();
      expect(redis.zsets.size).toBe(0);
      await admit(redisGuard);
    });

    it('keeps counts in Redis with expiries on every key', async () => {
      const redis = fakeRedis(now);
      const redisGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );

      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) {
        await redisGuard.recordFailure('fan@example.com', '203.0.113.7');
      }
      await expect(redisGuard.check('fan@example.com')).resolves.toMatchObject({
        allowed: false,
        reason: 'account_locked',
      });

      for (const [key, entry] of redis.data) {
        expect(key).not.toContain('fan@example.com'); // addresses are hashed
        expect(entry.expiresAt).not.toBeNull();
      }
    });

    it('falls back to in-process limits when Redis errors', async () => {
      const broken = {
        incr: jest.fn().mockRejectedValue(new Error('connection refused')),
        get: jest.fn().mockRejectedValue(new Error('connection refused')),
        set: jest.fn().mockRejectedValue(new Error('connection refused')),
        ttl: jest.fn().mockRejectedValue(new Error('connection refused')),
        expire: jest.fn().mockRejectedValue(new Error('connection refused')),
        del: jest.fn().mockRejectedValue(new Error('connection refused')),
      };
      const fallbackGuard = new LoginGuard(
        new RedisLoginGuardStore(broken as any),
        new MemoryLoginGuardStore(now)
      );

      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) {
        await fallbackGuard.recordFailure('fan@example.com', '203.0.113.7');
      }
      await expect(fallbackGuard.check('fan@example.com')).resolves.toMatchObject({
        allowed: false,
      });
      expect(logger.error).toHaveBeenCalled();
    });

    it('clears failures counted during an outage after a later successful sign-in', async () => {
      const redis = fakeRedis(now);
      const outage = new Error('connection refused');
      const flakyGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );

      redis.state.down = outage;
      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES - 1; i++) {
        await flakyGuard.recordFailure('fan@example.com', null);
      }
      redis.state.down = null;
      await flakyGuard.recordSuccess('fan@example.com');

      redis.state.down = outage;
      await expect(flakyGuard.recordFailure('fan@example.com', null)).resolves.toBe(false);
      await expect(flakyGuard.check('fan@example.com')).resolves.toEqual({ allowed: true });
    });

    it('still locks when Redis reads work but writes fail', async () => {
      const redis = fakeRedis(now);
      const writeError = new Error('READONLY You can\'t write against a read only replica.');
      redis.incr.mockRejectedValue(writeError);
      redis.set.mockRejectedValue(writeError);
      redis.del.mockRejectedValue(writeError);
      const partialGuard = new LoginGuard(
        new RedisLoginGuardStore(redis as any),
        new MemoryLoginGuardStore(now)
      );

      for (let i = 0; i < LOGIN_LIMITS.ACCOUNT_MAX_FAILURES; i++) {
        await partialGuard.recordFailure('fan@example.com', '203.0.113.7');
      }
      await expect(partialGuard.check('fan@example.com', '198.51.100.9')).resolves.toMatchObject({
        allowed: false,
        reason: 'account_locked',
      });
    });
  });
});

describe('clientIpFromHeaders', () => {
  it('reads the first X-Forwarded-For entry from a plain header object', () => {
    expect(clientIpFromHeaders({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })).toBe('203.0.113.7');
  });

  it('falls back to X-Real-IP, then to nothing', () => {
    expect(clientIpFromHeaders({ 'x-real-ip': '192.0.2.5' })).toBe('192.0.2.5');
    expect(clientIpFromHeaders({})).toBeNull();
    expect(clientIpFromHeaders(undefined)).toBeNull();
  });

  it('reads a Headers-like object', () => {
    const headers = { get: (name: string) => (name === 'x-forwarded-for' ? '198.51.100.2' : null) };
    expect(clientIpFromHeaders(headers as any)).toBe('198.51.100.2');
  });
});

describe('loginBlockedMessage', () => {
  it('rounds up to whole minutes', () => {
    expect(loginBlockedMessage(900)).toBe('Too many sign-in attempts. Try again in 15 minutes.');
    expect(loginBlockedMessage(30)).toBe('Too many sign-in attempts. Try again in 1 minute.');
  });
});
