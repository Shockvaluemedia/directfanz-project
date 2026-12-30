import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { isSeeId, type SeeEventEnvelope, type SeeEventPayloads } from './contracts';
import { PILOT_TERRITORY, readReleaseClearance } from './eligibility';

export const DIRECTFANZ_CONSUMED_EVENTS = ['release.published@1', 'clearance.changed@1'] as const;
export type DirectFanzConsumedEvent = (typeof DIRECTFANZ_CONSUMED_EVENTS)[number];

export function consumedEventKey(type: string, version: number): DirectFanzConsumedEvent | null {
  const key = `${type}@${version}`;
  return (DIRECTFANZ_CONSUMED_EVENTS as readonly string[]).includes(key)
    ? (key as DirectFanzConsumedEvent)
    : null;
}

export class SeeEventConflict extends Error {}

/** The event can't be applied yet (mapping not approved, decision unreadable); the sender should retry. */
export class SeeEventRetryLater extends Error {}

const hash = (body: string) => createHash('sha256').update(body).digest('hex');

async function prepareDraft(
  tx: Prisma.TransactionClient,
  payload: SeeEventPayloads['release.published@1'],
  tenantRef?: string
) {
  if (payload.release_type !== 'single' || payload.see_recording_ids.length !== 1) {
    throw new SeeEventConflict('The pilot accepts one recording per single');
  }
  const artistId = payload.see_artist_id;
  const artist = await tx.see_artists.findUnique({ where: { artistId } });
  if (!artist?.enabled) {
    // The operator may approve or re-enable the mapping later. Roll back and retry.
    throw new SeeEventRetryLater('Artist mapping not approved yet');
  }
  if (tenantRef && tenantRef !== artist.tenantRef) {
    throw new SeeEventConflict('Artist mapping unavailable');
  }

  const releaseId = payload.see_release_id;
  const payloadHash = hash(JSON.stringify(payload, Object.keys(payload).sort()));
  const created = await tx.see_releases.createMany({
    data: {
      releaseId,
      artistId,
      tenantRef: artist.tenantRef,
      recordingId: payload.see_recording_ids[0],
      payloadHash,
    },
    skipDuplicates: true,
  });
  if (!created.count) {
    const existing = await tx.see_releases.findUniqueOrThrow({ where: { releaseId } });
    if (existing.payloadHash !== payloadHash)
      throw new SeeEventConflict('Release already registered');
    return;
  }

  // Only an artist can attach private media, set a price and explicitly publish.
  await tx.drops.create({
    data: {
      id: randomUUID(),
      artistId: artist.localArtistId,
      seeReleaseId: releaseId,
      title: payload.title,
      startsAt: new Date(payload.release_date),
      price: 0,
      status: 'DRAFT',
    },
  });
}

/** Persist the receipt and its business effect together, including concurrent retries. */
export async function handleSeeEvent(
  key: DirectFanzConsumedEvent,
  event: SeeEventEnvelope,
  rawBody: string
): Promise<'applied' | 'duplicate'> {
  const release =
    key === 'release.published@1'
      ? (event.payload as SeeEventPayloads['release.published@1'])
      : null;
  const signal =
    key === 'clearance.changed@1'
      ? (event.payload as SeeEventPayloads['clearance.changed@1'])
      : null;
  const assetId = release ? release.see_release_id : signal!.see_asset_id;
  const bodyHash = hash(rawBody);
  let suspend = false;
  // Resolve out-of-order signals against the authoritative release decision.
  // A clearance alone can never publish or reopen an offer.
  if (signal?.territory === PILOT_TERRITORY && isSeeId(assetId, 'release')) {
    const linked = await prisma.see_releases.findUnique({ where: { releaseId: assetId } });
    if (linked) {
      if (event.tenant_ref && linked.tenantRef !== event.tenant_ref) {
        throw new SeeEventConflict('Release mapping unavailable');
      }
      const cleared = await readReleaseClearance(assetId, linked.tenantRef);
      // Never suspend on an unreadable decision; ask for redelivery instead.
      if (cleared === null) throw new SeeEventRetryLater('Clearance decision unavailable');
      suspend = !cleared;
    }
  }
  return prisma.$transaction(async tx => {
    const receipt = await tx.see_event_inbox.createMany({
      data: {
        eventId: event.event_id,
        sourceApp: event.source_app,
        eventType: key,
        assetId,
        bodyHash,
        occurredAt: new Date(event.occurred_at),
        territory: signal?.territory,
        status: signal?.status,
        effectiveDate: signal?.effective_date,
      },
      skipDuplicates: true,
    });
    if (!receipt.count) {
      const existing = await tx.see_event_inbox.findUniqueOrThrow({
        where: { eventId: event.event_id },
      });
      if (existing.bodyHash !== bodyHash) throw new SeeEventConflict('Event ID already used');
      return 'duplicate';
    }
    if (release) await prepareDraft(tx, release, event.tenant_ref);
    if (suspend) {
      // Keep the checkout reservation until Stripe reports expiry or payment.
      // A later republish cannot silently release an order flagged for review.
      await tx.purchases.updateMany({
        where: { seeReleaseId: assetId, status: 'PENDING' },
        data: { reviewReason: 'RELEASE_UNAVAILABLE' },
      });
      await tx.drops.updateMany({
        where: { seeReleaseId: assetId, status: 'PUBLISHED' },
        data: { status: 'ARCHIVED' },
      });
    }
    logger.info('SEE event received', {
      see_event_type: event.type,
      see_event_id: event.event_id,
      see_asset_id: assetId,
    });
    return 'applied';
  });
}
