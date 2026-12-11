/**
 * Handlers for the S.E.E. events DirectFanz consumes.
 *
 * PLACEHOLDER: not persisted. Each handler only writes one structured log line (event type,
 * event_id and the SEE IDs in the payload; never titles, dates, territories or anything else).
 * Storing these events needs see_* columns or tables, which need a Prisma migration that is out of
 * scope for the first, flag-off integration point.
 */
import { logger } from '@/lib/logger';
import type { SeeEventEnvelope, SeeEventPayloads } from './contracts';

/** The events DirectFanz consumes, as `<type>@<version>`. */
export const DIRECTFANZ_CONSUMED_EVENTS = ['release.published@1', 'clearance.changed@1'] as const;
export type DirectFanzConsumedEvent = (typeof DIRECTFANZ_CONSUMED_EVENTS)[number];

export function consumedEventKey(type: string, version: number): DirectFanzConsumedEvent | null {
  const key = `${type}@${version}`;
  return (DIRECTFANZ_CONSUMED_EVENTS as readonly string[]).includes(key)
    ? (key as DirectFanzConsumedEvent)
    : null;
}

type Handler<K extends DirectFanzConsumedEvent> = (
  event: SeeEventEnvelope<SeeEventPayloads[K]>
) => Promise<void>;

/** PLACEHOLDER: logs only, not persisted. */
export const handleReleasePublished: Handler<'release.published@1'> = async event => {
  logger.info('SEE event received (placeholder, not persisted)', {
    see_event_type: event.type,
    see_event_version: event.version,
    see_event_id: event.event_id,
    see_release_id: event.payload.see_release_id,
    see_artist_id: event.payload.see_artist_id,
    see_recording_ids: event.payload.see_recording_ids,
  });
};

/** PLACEHOLDER: logs only, not persisted. */
export const handleClearanceChanged: Handler<'clearance.changed@1'> = async event => {
  logger.info('SEE event received (placeholder, not persisted)', {
    see_event_type: event.type,
    see_event_version: event.version,
    see_event_id: event.event_id,
    see_asset_id: event.payload.see_asset_id,
  });
};

/** Dispatches an already validated and signature-checked event that DirectFanz consumes. */
export async function handleSeeEvent(
  key: DirectFanzConsumedEvent,
  event: SeeEventEnvelope
): Promise<void> {
  switch (key) {
    case 'release.published@1':
      return handleReleasePublished(
        event as unknown as SeeEventEnvelope<SeeEventPayloads['release.published@1']>
      );
    case 'clearance.changed@1':
      return handleClearanceChanged(
        event as unknown as SeeEventEnvelope<SeeEventPayloads['clearance.changed@1']>
      );
  }
}
