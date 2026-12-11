/**
 * Recently seen S.E.E. event IDs, so a redelivered event is acknowledged without being handled
 * twice.
 *
 * In-memory and per process: bounded by count and age, lost on restart, and not shared between
 * instances. That is enough for a flag-off placeholder whose handlers only log. Durable dedupe
 * (exactly-once handling across restarts and instances) needs a see_event_inbox table keyed by
 * event_id, which needs a Prisma migration and is deliberately out of scope here.
 */

export const SEE_DEDUPE_MAX_ENTRIES = 10_000;
export const SEE_DEDUPE_TTL_MS = 24 * 60 * 60 * 1000;

// Map keeps insertion order, so the first key is always the oldest.
const seen = new Map<string, number>();

function prune(now: number): void {
  for (const [id, at] of seen) {
    if (now - at < SEE_DEDUPE_TTL_MS && seen.size <= SEE_DEDUPE_MAX_ENTRIES) break;
    seen.delete(id);
  }
}

export function wasSeeEventSeen(eventId: string, now: number = Date.now()): boolean {
  prune(now);
  const at = seen.get(eventId);
  return at !== undefined && now - at < SEE_DEDUPE_TTL_MS;
}

export function markSeeEventSeen(eventId: string, now: number = Date.now()): void {
  seen.delete(eventId);
  seen.set(eventId, now);
  prune(now);
}

/** Test helper. */
export function resetSeeEventDedupe(): void {
  seen.clear();
}
