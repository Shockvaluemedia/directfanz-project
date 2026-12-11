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
import { createHash } from 'crypto';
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
  /** Set once released, so settling twice never frees someone else's slot. */
  released?: boolean;
}

export type LoginCheck =
  | { allowed: true; reservation?: LoginReservation }
  | { allowed: false; reason: 'account_locked' | 'ip_limited'; retryAfterSeconds: number };

/** Minimal key-value operations the guard needs; Redis or in-memory. */
export interface LoginGuardStore {
  /** Increment a counter, starting its expiry on the first increment. */
  incr(key: string, ttlSeconds: number): Promise<number>;
  /** Decrement a counter, never below zero. */
  decr(key: string): Promise<number>;
  get(key: string): Promise<number | null>;
  set(key: string, value: number, ttlSeconds: number): Promise<void>;
  /** Seconds left before the key expires, or 0 when it is missing. */
  ttl(key: string): Promise<number>;
  del(...keys: string[]): Promise<void>;
}

export class MemoryLoginGuardStore implements LoginGuardStore {
  private entries = new Map<string, { value: number; expiresAt: number }>();
  private lastSweep = 0;

  constructor(private now: () => number = Date.now) {}

  /** Entries this store currently holds, expired or not (for tests). */
  get size() {
    return this.entries.size;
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

  async decr(key: string) {
    const entry = this.live(key);
    if (!entry) return 0;
    entry.value = Math.max(0, entry.value - 1);
    return entry.value;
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

const DECR_OR_DELETE_SCRIPT = `
local value = redis.call('DECR', KEYS[1])
if value <= 0 then
  redis.call('DEL', KEYS[1])
  return 0
end
return value
`;

export class RedisLoginGuardStore implements LoginGuardStore {
  constructor(private redis: RedisLike) {}

  async incr(key: string, ttlSeconds: number) {
    const value = await this.redis.incr(key);
    // Only the first increment starts the window, so failures can't keep
    // extending it, and a key never ends up without an expiry.
    if (value === 1 || (await this.redis.ttl(key)) < 0) {
      await this.redis.expire(key, ttlSeconds);
    }
    return value;
  }

  async decr(key: string) {
    // One atomic step, so a concurrent INCR from another instance can't land
    // between the decrement and the cleanup and lose its reservation. DECR on a
    // missing (expired) key would create it at -1 with no expiry, so drop it.
    const value = await this.redis.eval(DECR_OR_DELETE_SCRIPT, 1, key);
    return Number(value);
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
    if (this.primary) {
      try {
        return await op(this.primary);
      } catch (error) {
        logger.error('Login guard: Redis unavailable, using in-process limits', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return op(this.fallback);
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
      const pending = await store.incr(accountPendingKey(email), PENDING_TTL_SECONDS);
      const failures = await this.accountFailures(store, email);
      // recordFailure() sets the lock before it clears the failure count, so a
      // count that was just cleared by a lock is caught by this second lock read.
      const lockSeconds = await store.ttl(accountLockKey(email));
      if (lockSeconds > 0 || failures + pending > LOGIN_LIMITS.ACCOUNT_MAX_FAILURES) {
        await store.decr(accountPendingKey(email));
        return {
          allowed: false as const,
          reason: 'account_locked' as const,
          retryAfterSeconds:
            lockSeconds > 0 ? lockSeconds : (await store.ttl(accountPendingKey(email))) || PENDING_TTL_SECONDS,
        };
      }
      return { allowed: true, reservation: { store } };
    });
  }

  /**
   * Confirmed failures for the account in `store`, plus any counted in-process
   * during a Redis outage, so recovering from an outage doesn't reset the
   * account's budget of wrong passwords.
   */
  private async accountFailures(store: LoginGuardStore, email: string, counted?: number) {
    const inStore = counted ?? (await store.get(accountFailuresKey(email))) ?? 0;
    if (!this.primary || store === this.fallback) return inStore;
    try {
      return inStore + ((await this.fallback.get(accountFailuresKey(email))) ?? 0);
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
      const ipFailures = (await store.get(ipFailuresKey(ip))) ?? 0;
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
    const locked = await this.run(async store => {
      if (ip) await store.incr(ipFailuresKey(ip), LOGIN_LIMITS.IP_WINDOW_SECONDS);
      // Count the failure (and set any lock) before releasing the reservation,
      // so failures + in-flight never dips below the true total and a
      // concurrent begin() can't take the slot before this failure counts.
      // The lock is set before the count is cleared, which begin() relies on.
      const counted = await store.incr(accountFailuresKey(email), LOGIN_LIMITS.ACCOUNT_WINDOW_SECONDS);
      const failures = await this.accountFailures(store, email, counted);
      let locked = false;
      if (failures >= LOGIN_LIMITS.ACCOUNT_MAX_FAILURES) {
        await store.set(accountLockKey(email), 1, LOGIN_LIMITS.LOCK_SECONDS);
        await store.del(accountFailuresKey(email));
        if (store !== this.fallback) await this.fallback.del(accountFailuresKey(email));
        logger.securityEvent('Account locked after repeated failed sign-ins', 'medium', {
          account: hash(normalizeLoginEmail(email)),
          lockSeconds: LOGIN_LIMITS.LOCK_SECONDS,
        });
        locked = true;
      }
      return locked;
    });
    await this.release(email, options.reservation);
    return locked;
  }

  /**
   * Release a reservation in the store that holds it, after the attempt's
   * outcome is counted. If that store is unreachable, the reservation expires
   * on its own after PENDING_TTL_SECONDS.
   */
  private async release(email: string, reservation?: LoginReservation) {
    if (!reservation || reservation.released) return;
    reservation.released = true;
    try {
      await reservation.store.decr(accountPendingKey(email));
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
    await this.run(store => store.del(accountFailuresKey(email)));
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
