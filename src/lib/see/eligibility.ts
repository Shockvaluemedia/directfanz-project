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

// Media players send many requests at once. Delivery checks for the same release share the one
// already running, so a busy player costs Rights one call at a time. Answers are never kept.
const deliveryChecks = new Map<string, Promise<boolean>>();

/**
 * Whether delivery of an already sold release is paused. Only a current cleared decision
 * delivers, so an unreadable decision also pauses. Nothing is stored: access returns as soon
 * as Rights reports the founder's reinstatement.
 */
export async function releaseOnHold(
  release: { releaseId: string; tenantRef: string } | null | undefined
): Promise<boolean> {
  if (!release) return false;
  const key = `${release.tenantRef}:${release.releaseId}`;
  let check = deliveryChecks.get(key);
  if (!check) {
    check = releaseCleared(release.releaseId, release.tenantRef).finally(() =>
      deliveryChecks.delete(key)
    );
    deliveryChecks.set(key, check);
  }
  return !(await check);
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
