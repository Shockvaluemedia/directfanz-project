import { prisma } from '@/lib/prisma';
import { getSeeConfig } from './config';
import { createSeeApiClient, isSeeFlagOn, isSeeId } from './contracts';

export const PILOT_TERRITORY = 'US';

/**
 * Release clearance is computed by Rights from the underlying work and master.
 * A notification is a refresh signal only. Always read the current decision for
 * the authorized tenant before a new commercial action.
 */
export async function releaseCleared(releaseId: string, tenantRef: string): Promise<boolean> {
  return (await readReleaseClearance(releaseId, tenantRef)) === true;
}

/**
 * The current US decision: true when cleared, false when Rights says it is not
 * cleared, and null when the decision could not be read (integration not
 * configured, missing or expired token, timeout, network error). Callers that
 * take a lasting action on "not cleared" must not treat null as false.
 */
export async function readReleaseClearance(
  releaseId: string,
  tenantRef: string
): Promise<boolean | null> {
  if (!isSeeId(releaseId, 'release')) return false;
  const config = getSeeConfig();
  const token = process.env.SEE_RIGHTS_ACCESS_TOKEN;
  if (!config.enabled || !config.origins.api || !token) return null;

  const client = createSeeApiClient({
    baseUrl: config.origins.api,
    getAccessToken: async () => token,
    timeoutMs: 3000,
    fetchImpl: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set('x-tenant-id', tenantRef);
      return fetch(url, { ...init, headers, cache: 'no-store' });
    },
  });
  try {
    const decision = await client.getClearance(releaseId, PILOT_TERRITORY);
    const date = decision.effective_date;
    return (
      decision.see_asset_id === releaseId &&
      decision.territory === PILOT_TERRITORY &&
      decision.status === 'cleared' &&
      typeof date === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      new Date(date).toISOString().slice(0, 10) === date &&
      date <= new Date().toISOString().slice(0, 10)
    );
  } catch {
    return null;
  }
}

// Delivery checks normally ask Rights every time, so a hold applies at once. To stop a buyer from
// flooding Rights through playback or the drop page, each release gets a budget of fresh checks.
// Past it, the last answer is reused for a few seconds, so a hold waits at most that long.
const CHECK_WINDOW_MS = 10_000;
const CHECKS_PER_WINDOW = 30;
const REUSE_MS = 5_000;
const MAX_TRACKED = 1_000;

interface DeliveryChecks {
  windowStart: number;
  count: number;
  running?: Promise<boolean>;
  last?: { onHold: boolean; at: number };
}
const deliveryChecks = new Map<string, DeliveryChecks>();

function checksFor(key: string, now: number): DeliveryChecks {
  let checks = deliveryChecks.get(key);
  if (!checks) {
    if (deliveryChecks.size >= MAX_TRACKED) {
      for (const [k, c] of deliveryChecks) {
        if (!c.running && now - c.windowStart >= CHECK_WINDOW_MS) deliveryChecks.delete(k);
      }
    }
    checks = { windowStart: now, count: 0 };
    deliveryChecks.set(key, checks);
  } else if (now - checks.windowStart >= CHECK_WINDOW_MS) {
    checks.windowStart = now;
    checks.count = 0;
  }
  return checks;
}

/**
 * Whether delivery of an already sold release is paused. Only a current cleared decision
 * delivers, so an unreadable decision also pauses. Nothing is stored in the database: access
 * returns as soon as Rights reports the founder's reinstatement.
 */
export async function releaseOnHold(
  release: { releaseId: string; tenantRef: string } | null | undefined
): Promise<boolean> {
  if (!release) return false;
  const now = Date.now();
  const checks = checksFor(`${release.tenantRef}:${release.releaseId}`, now);
  if (checks.running) return checks.running;
  if (checks.count >= CHECKS_PER_WINDOW && checks.last && now - checks.last.at < REUSE_MS) {
    return checks.last.onHold;
  }
  checks.count++;
  checks.running = releaseCleared(release.releaseId, release.tenantRef)
    .then(cleared => {
      // Aged from when the check began, since that is the latest moment it can vouch for.
      checks.last = { onHold: !cleared, at: now };
      return !cleared;
    })
    .finally(() => {
      checks.running = undefined;
    });
  return checks.running;
}

export const RIGHTS_HOLD_MESSAGE =
  'This release is paused while its rights are reviewed. Your purchase is safe.';

export async function canSellRelease(
  releaseId: string,
  artistId: string,
  dropId: string,
  // During initial activation the content is attached by the same PATCH.
  activating?: { contentIds?: string[]; recordingId?: string }
): Promise<boolean> {
  if (!isSeeFlagOn(process.env.SEE_CHECKOUT_ENABLED)) return false;
  const release = await prisma.see_releases.findUnique({
    where: { releaseId },
    include: {
      artist: true,
      drop: { select: { id: true, status: true, drop_content: { select: { contentId: true } } } },
    },
  });
  if (
    !release?.artist.enabled ||
    release.artist.localArtistId !== artistId ||
    release.drop?.id !== dropId ||
    (!activating && release.drop.status !== 'PUBLISHED')
  )
    return false;

  if (activating?.contentIds && activating.recordingId !== release.recordingId) return false;
  const contentIds = activating?.contentIds ?? release.drop.drop_content.map(c => c.contentId);
  if (contentIds.length !== 1) return false;
  const owned = await prisma.content.findFirst({
    where: {
      id: contentIds[0],
      artistId,
      type: 'AUDIO',
      visibility: 'PRIVATE',
      status: 'PUBLISHED',
    },
    select: { id: true },
  });
  return Boolean(owned) && releaseCleared(releaseId, release.tenantRef);
}

export async function hasVerifiedMarket(fanId?: string): Promise<boolean> {
  if (!fanId) return false;
  const market = await prisma.see_markets.findFirst({
    where: { fanId, country: PILOT_TERRITORY, validUntil: { gt: new Date() } },
    select: { country: true },
  });
  return Boolean(market);
}
