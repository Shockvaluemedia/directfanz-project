/**
 * Sign-in rate limit and account lockout, shared by every place that checks a
 * password (the NextAuth credentials provider and POST /api/auth/login).
 *
 * Counts live in Redis so they hold across server instances and restarts. If
 * Redis is not configured or a Redis call fails, the guard falls back to an
 * in-process store: still a limit per instance, never no limit at all.
 *
 * Two limits apply:
 * - Per account: after ACCOUNT_MAX_FAILURES wrong passwords inside the window,
 *   the address is locked for LOCK_SECONDS. Unknown addresses are counted the
 *   same way, so a lockout never reveals whether an account exists.
 * - Per client IP: after IP_MAX_FAILURES failures inside the window, that IP
 *   is refused for the rest of the window, which slows password spraying across
 *   many addresses.
 */
import { createHash, randomUUID } from 'crypto';
import { getRedisClient } from './redis';
import { logger } from './logger';

export const LOGIN_LIMITS = {
  ACCOUNT_MAX_FAILURES: 5,
  ACCOUNT_WINDOW_SECONDS: 15 * 60,
  LOCK_SECONDS: 15 * 60,
  IP_MAX_FAILURES: 20,
  IP_WINDOW_SECONDS: 15 * 60,
} as const;

/** How long an unsettled in-flight attempt holds its reservation. */
const PENDING_TTL_SECONDS = 60;

/**
 * An in-flight attempt reserved by begin(). It remembers the store that holds
 * the reservation, so it is released there even if Redis goes down or comes
 * back before the attempt settles.
 */
export interface LoginReservation {
  readonly store: LoginGuardStore;
  /** Unique per attempt, so releasing it can only ever free its own slot. */
  readonly id: string;
}

export type LoginCheck =
  | { allowed: true; reservation?: LoginReservation }
  | { allowed: false; reason: 'account_locked' | 'ip_limited'; retryAfterSeconds: number };

/** Minimal key-value operations the guard needs; Redis or in-memory. */
export interface LoginGuardStore {
  /** Increment a counter, starting its expiry on the first increment. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /**
   * Add `id` to the set of in-flight attempts at `key`, dropping members whose
   * TTL has passed, and return how many are live (including this one).
   */
  reserve(key: string, id: string, ttlSeconds: number): Promise<number>;
  /** Remove `id` from the set at `key`; a no-op if it already expired. */
  release(key: string, id: string): Promise<void>;
  /** How many live reservations the set at `key` holds. */
  reservations(key: string): Promise<number>;
  get(key: string): Promise<number | null>;
  set(key: string, value: number, ttlSeconds: number): Promise<void>;
  /** Seconds left before the key expires, or 0 when it is missing. */
  ttl(key: string): Promise<number>;
  del(...keys: string[]): Promise<void>;
}

export class MemoryLoginGuardStore implements LoginGuardStore {
  private entries = new Map<string, { value: number; expiresAt: number }>();
  private reserved = new Map<string, Map<string, number>>();
  private lastSweep = 0;

  constructor(private now: () => number = Date.now) {}

  /** Keys this store currently holds, expired or not (for tests). */
  get size() {
    return this.entries.size + this.reserved.size;
  }

  /**
   * Drop expired entries at most once a minute, on writes, so addresses that
   * fail once and never come back don't accumulate on a long-running server.
   */
  private sweep() {
    const now = this.now();
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
    for (const key of this.reserved.keys()) this.liveReservations(key);
  }

  /** Live members at `key`, with expired ones (and an empty set) dropped. */
  private liveReservations(key: string) {
    const members = this.reserved.get(key);
    if (!members) return undefined;
    const now = this.now();
    for (const [id, expiresAt] of members) {
      if (expiresAt <= now) members.delete(id);
    }
    if (members.size === 0) {
      this.reserved.delete(key);
      return undefined;
    }
    return members;
  }

  private live(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  async incr(key: string, ttlSeconds: number) {
    this.sweep();
    const entry = this.live(key);
    if (entry) {
      entry.value += 1;
      return entry.value;
    }
    this.entries.set(key, { value: 1, expiresAt: this.now() + ttlSeconds * 1000 });
    return 1;
  }

  async reserve(key: string, id: string, ttlSeconds: number) {
    this.sweep();
    const members = this.liveReservations(key) ?? new Map<string, number>();
    members.set(id, this.now() + ttlSeconds * 1000);
    this.reserved.set(key, members);
    return members.size;
  }

  async reservations(key: string) {
    return this.liveReservations(key)?.size ?? 0;
  }

  async release(key: string, id: string) {
    const members = this.liveReservations(key);
    if (!members) return;
    members.delete(id);
    if (members.size === 0) this.reserved.delete(key);
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: number, ttlSeconds: number) {
    this.sweep();
    this.entries.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 });
  }

  async ttl(key: string) {
    const entry = this.live(key);
    return entry ? Math.max(1, Math.ceil((entry.expiresAt - this.now()) / 1000)) : 0;
  }

  async del(...keys: string[]) {
    keys.forEach(key => this.entries.delete(key));
  }
}

type RedisLike = NonNullable<ReturnType<typeof getRedisClient>>;

/**
 * Reservations are a sorted set of attempt ids scored by expiry (Redis server
 * time, so instance clocks don't matter). One script prunes expired ids, adds
 * this one, refreshes the key's expiry and counts, atomically.
 */
const RESERVE_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local ttl = tonumber(ARGV[2]) * 1000
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
redis.call('ZADD', KEYS[1], now + ttl, ARGV[1])
redis.call('PEXPIRE', KEYS[1], ttl)
return redis.call('ZCARD', KEYS[1])
`;

/**
 * Create the counter with its window (SET NX EX) and increment it in one
 * atomic step, so an increment can never land without an expiry and a failed
 * call never leaves a half-applied count behind for the fallback to repeat.
 */
const INCR_SCRIPT = `
redis.call('SET', KEYS[1], 0, 'EX', tonumber(ARGV[1]), 'NX')
return redis.call('INCR', KEYS[1])
`;

const COUNT_RESERVATIONS_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
return redis.call('ZCARD', KEYS[1])
`;

export class RedisLoginGuardStore implements LoginGuardStore {
  constructor(private redis: RedisLike) {}

  async incr(key: string, ttlSeconds: number) {
    // Only the first increment starts the window, so failures can't keep
    // extending it.
    return Number(await this.redis.eval(INCR_SCRIPT, 1, key, String(ttlSeconds)));
  }

  async reservations(key: string) {
    return Number(await this.redis.eval(COUNT_RESERVATIONS_SCRIPT, 1, key));
  }

  async reserve(key: string, id: string, ttlSeconds: number) {
    const count = await this.redis.eval(RESERVE_SCRIPT, 1, key, id, String(ttlSeconds));
    return Number(count);
  }

  async release(key: string, id: string) {
    // Removes only this attempt's id, so a late release can never free a slot
    // that belongs to a newer attempt.
    await this.redis.zrem(key, id);
  }

  async get(key: string) {
    const value = await this.redis.get(key);
    return value === null ? null : Number(value);
  }

  async set(key: string, value: number, ttlSeconds: number) {
    await this.redis.set(key, String(value), 'EX', ttlSeconds);
  }

  async ttl(key: string) {
    const seconds = await this.redis.ttl(key);
    return seconds > 0 ? seconds : 0;
  }

  async del(...keys: string[]) {
    if (keys.length > 0) await this.redis.del(...keys);
  }
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 32);

/** Matches how registration and password reset normalise addresses. */
export const normalizeLoginEmail = (email: string) => email.trim().toLowerCase();

const accountFailuresKey = (email: string) => `login:fail:acct:${hash(normalizeLoginEmail(email))}`;
const accountPendingKey = (email: string) => `login:pend:acct:${hash(normalizeLoginEmail(email))}`;
/** In-process note that a successful sign-in could not clear the Redis count. */
const accountResetKey = (email: string) => `login:reset:acct:${hash(normalizeLoginEmail(email))}`;
const accountLockKey = (email: string) => `login:lock:acct:${hash(normalizeLoginEmail(email))}`;
const ipFailuresKey = (ip: string) => `login:fail:ip:${hash(ip)}`;

/**
 * Client IP from proxy headers. The first X-Forwarded-For entry is only as
 * trustworthy as the proxy in front of the app; the account lockout does not
 * depend on it.
 */
export function clientIpFromHeaders(
  headers: Headers | Record<string, string | string[] | undefined> | undefined
): string | null {
  if (!headers) return null;
  const read = (name: string): string | undefined => {
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get(name) ?? undefined;
    }
    const value = (headers as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(value) ? value[0] : value;
  };
  const forwarded = read('x-forwarded-for');
  const ip = forwarded ? forwarded.split(',')[0].trim() : read('x-real-ip')?.trim();
  return ip || null;
}

export class LoginGuard {
  constructor(private primary: LoginGuardStore | null, private fallback: LoginGuardStore) {}

  /** Run against Redis, dropping to the in-process store if Redis errors. */
  private async run<T>(op: (store: LoginGuardStore) => Promise<T>): Promise<T> {
    return (await this.runOn(op)).value;
  }

  /**
   * run(), also reporting which store the operation completed in. A failed
   * operation is replayed whole against the fallback, so each one passed here
   * must either change nothing when it fails or be safe to repeat: keep them to
   * a single atomic write, or clean up before rethrowing.
   */
  private async runOn<T>(
    op: (store: LoginGuardStore) => Promise<T>
  ): Promise<{ value: T; store: LoginGuardStore }> {
    if (this.primary) {
      try {
        return { value: await op(this.primary), store: this.primary };
      } catch (error) {
        logger.error('Login guard: Redis unavailable, using in-process limits', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { value: await op(this.fallback), store: this.fallback };
  }

  async check(email: string, ip?: string | null): Promise<LoginCheck> {
    const result = await this.run(store => this.evaluate(store, email, ip));
    if (!result.allowed || !this.primary) return result;
    // If Redis reads work but writes fail (read-only failover, missing write
    // permission), recordFailure() counts into the in-process store. Check it
    // too, so a partial Redis failure cannot silently switch the lockout off.
    return this.evaluate(this.fallback, email, ip);
  }

  /**
   * check() plus an atomic reservation of one in-flight attempt, made before the
   * password is verified. In-flight attempts are counted apart from confirmed
   * failures, and a request is refused once failures + in-flight attempts would
   * pass ACCOUNT_MAX_FAILURES, so a concurrent burst can't get more passwords
   * checked than the limit allows. Settle every allowed begin() with
   * recordFailure() or recordSuccess() passing `{ reservation }` from the
   * result; a request that never settles is released when PENDING_TTL_SECONDS runs out.
   */
  async begin(email: string, ip?: string | null): Promise<LoginCheck> {
    // When Redis is in use, consult the in-process store first (see check()).
    // Checking it before reserving means a refusal here never leaves a Redis
    // reservation behind that nobody will settle.
    if (this.primary) {
      const local = await this.evaluate(this.fallback, email, ip);
      if (!local.allowed) return local;
    }
    return this.run(async (store): Promise<LoginCheck> => {
      const pre = await this.evaluate(store, email, ip);
      if (!pre.allowed) return pre;
      const id = randomUUID();
      const reserved = await store.reserve(accountPendingKey(email), id, PENDING_TTL_SECONDS);
      let pending: number;
      let failures: number;
      let lockSeconds: number;
      try {
        pending = reserved + (await this.localReservations(store, email));
        failures = await this.accountFailures(store, email);
        // recordFailure() sets the lock before it clears the failure count, so
        // a count just cleared by a lock is caught by this second lock read.
        lockSeconds = await store.ttl(accountLockKey(email));
      } catch (error) {
        // Don't strand this reservation when run() retries in the fallback.
        await store.release(accountPendingKey(email), id).catch(() => undefined);
        throw error;
      }
      if (lockSeconds > 0 || failures + pending > LOGIN_LIMITS.ACCOUNT_MAX_FAILURES) {
        await store.release(accountPendingKey(email), id);
        return {
          allowed: false as const,
          reason: 'account_locked' as const,
          retryAfterSeconds:
            lockSeconds > 0 ? lockSeconds : (await store.ttl(accountPendingKey(email))) || PENDING_TTL_SECONDS,
        };
      }
      return { allowed: true, reservation: { store, id } };
    });
  }

  /**
   * Confirmed failures for the account in `store`, plus any counted in-process
   * during a Redis outage, so recovering from an outage doesn't reset the
   * account's budget of wrong passwords.
   */
  /**
   * Finish a reset that recordSuccess() couldn't apply in Redis, before Redis's
   * failure count is read or added to. Safe to repeat.
   */
  private async reconcile(store: LoginGuardStore, email: string) {
    if (!this.primary || store === this.fallback) return;
    if (!(await this.fallback.get(accountResetKey(email)))) return;
    await store.del(accountFailuresKey(email));
    await this.fallback.del(accountResetKey(email));
  }

  private async accountFailures(store: LoginGuardStore, email: string, counted?: number) {
    if (counted === undefined) await this.reconcile(store, email);
    const inStore = counted ?? (await store.get(accountFailuresKey(email))) ?? 0;
    if (!this.primary || store === this.fallback) return inStore;
    try {
      return inStore + ((await this.fallback.get(accountFailuresKey(email))) ?? 0);
    } catch {
      return inStore;
    }
  }

  /**
   * Attempts admitted in-process during a Redis outage that are still running,
   * so recovering from an outage doesn't hand out a fresh in-flight budget.
   */
  private async localReservations(store: LoginGuardStore, email: string) {
    if (!this.primary || store === this.fallback) return 0;
    try {
      return await this.fallback.reservations(accountPendingKey(email));
    } catch {
      return 0;
    }
  }

  /** Like accountFailures(), for the per-IP count. */
  private async ipFailures(store: LoginGuardStore, ip: string) {
    const inStore = (await store.get(ipFailuresKey(ip))) ?? 0;
    if (!this.primary || store === this.fallback) return inStore;
    try {
      return inStore + ((await this.fallback.get(ipFailuresKey(ip))) ?? 0);
    } catch {
      return inStore;
    }
  }

  /**
   * Release a reservation without counting a failure, for an attempt that
   * ended in an error (database or bcrypt failure, timeout) rather than a
   * password result. Confirmed failures are left as they are.
   */
  async cancel(email: string, reservation?: LoginReservation): Promise<void> {
    await this.release(email, reservation);
  }

  private async evaluate(store: LoginGuardStore, email: string, ip?: string | null): Promise<LoginCheck> {
    const lockSeconds = await store.ttl(accountLockKey(email));
    if (lockSeconds > 0) {
      return { allowed: false, reason: 'account_locked', retryAfterSeconds: lockSeconds };
    }
    if (ip) {
      const ipFailures = await this.ipFailures(store, ip);
      if (ipFailures >= LOGIN_LIMITS.IP_MAX_FAILURES) {
        const retryAfterSeconds = (await store.ttl(ipFailuresKey(ip))) || LOGIN_LIMITS.IP_WINDOW_SECONDS;
        return { allowed: false, reason: 'ip_limited', retryAfterSeconds };
      }
    }
    return { allowed: true };
  }

  /**
   * Count a wrong password (or unknown address). Returns true if this locked the
   * account. Pass the `reservation` begin() returned for this attempt.
   */
  async recordFailure(
    email: string,
    ip?: string | null,
    options: { reservation?: LoginReservation } = {}
  ): Promise<boolean> {
    // Each count is its own step, so a failure part-way never makes the
    // fallback replay a count that already landed in Redis.
    if (ip) await this.run(store => store.incr(ipFailuresKey(ip), LOGIN_LIMITS.IP_WINDOW_SECONDS));
    // Count the failure (and set any lock) before releasing the reservation,
    // so failures + in-flight never dips below the true total and a
    // concurrent begin() can't take the slot before this failure counts.
    // The lock is set before the count is cleared, which begin() relies on.
    const { value: counted, store } = await this.runOn(async s => {
      await this.reconcile(s, email);
      return s.incr(accountFailuresKey(email), LOGIN_LIMITS.ACCOUNT_WINDOW_SECONDS);
    });
    const failures = await this.accountFailures(store, email, counted);
    let locked = false;
    if (failures >= LOGIN_LIMITS.ACCOUNT_MAX_FAILURES) {
      // set() and del() are safe to repeat, so falling back part-way is fine;
      // check() and begin() consult both stores for a lock.
      await this.run(s => s.set(accountLockKey(email), 1, LOGIN_LIMITS.LOCK_SECONDS));
      await this.run(s => s.del(accountFailuresKey(email)));
      if (this.primary) await this.fallback.del(accountFailuresKey(email));
      logger.securityEvent('Account locked after repeated failed sign-ins', 'medium', {
        account: hash(normalizeLoginEmail(email)),
        lockSeconds: LOGIN_LIMITS.LOCK_SECONDS,
      });
      locked = true;
    }
    await this.release(email, options.reservation);
    return locked;
  }

  /**
   * Release a reservation in the store that holds it, after the attempt's
   * outcome is counted. If that store is unreachable, the reservation expires
   * on its own after PENDING_TTL_SECONDS.
   */
  private async release(email: string, reservation?: LoginReservation) {
    if (!reservation) return;
    try {
      await reservation.store.release(accountPendingKey(email), reservation.id);
    } catch (error) {
      logger.error('Login guard: could not release a sign-in reservation', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * A correct password clears the account's failure count. Pass the
   * `reservation` begin() returned for this attempt.
   */
  async recordSuccess(email: string, options: { reservation?: LoginReservation } = {}): Promise<void> {
    const { store } = await this.runOn(s => s.del(accountFailuresKey(email)));
    if (this.primary && store === this.fallback) {
      // Redis couldn't clear the count. Remember to, so its stale failures
      // aren't counted again once Redis is reachable (see reconcile()).
      await this.fallback.set(accountResetKey(email), 1, LOGIN_LIMITS.ACCOUNT_WINDOW_SECONDS);
    }
    await this.release(email, options.reservation);
    // Also clear failures counted in-process during an earlier Redis outage,
    // so a later outage can't resurrect them.
    if (this.primary) await this.fallback.del(accountFailuresKey(email));
  }
}

let sharedGuard: LoginGuard | null = null;

export function getLoginGuard(): LoginGuard {
  if (!sharedGuard) {
    const redis = getRedisClient();
    if (!redis && process.env.NODE_ENV === 'production') {
      logger.warn('Login guard: REDIS_URL is not set, sign-in limits are per server instance only');
    }
    sharedGuard = new LoginGuard(redis ? new RedisLoginGuardStore(redis) : null, new MemoryLoginGuardStore());
  }
  return sharedGuard;
}

/** Test hook: swap in a guard built on a store the test controls. */
export function setLoginGuardForTests(guard: LoginGuard | null) {
  sharedGuard = guard;
}

/** Plain-language message for a refused sign-in; same for known and unknown addresses. */
export function loginBlockedMessage(retryAfterSeconds: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`;
}

export { LOGIN_BLOCKED_ERROR } from './login-blocked';
