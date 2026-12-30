/**
 * Publishes the S.E.E. events DirectFanz produces to the shared SEE API, which routes them to the
 * consuming apps.
 *
 * Server only. Both one-off publishers and the durable sales outbox send
 * nothing unless SEE_INTEGRATION_ENABLED is on and a signing secret and SEE_API_ORIGIN are set.
 * It never throws for delivery problems; it returns { sent: false, reason } instead.
 */
import { logger } from '@/lib/logger';
import { getSeeConfig } from './config';
import {
  SEE_API_PATHS,
  findEventContract,
  SEE_SIGNATURE_HEADER,
  createSeeEvent,
  signSeeBody,
  validateSeeEvent,
  type SeeEventPayloads,
} from './contracts';

/** The events DirectFanz is allowed to produce, as `<type>@<version>`. */
export type DirectFanzProducedEvent = 'sale.period_totals@1' | 'artist.linked@1';

export type PublishSeeEventResult =
  | { sent: true; event_id: string }
  | { sent: false; reason: string };

export interface PublishSeeEventOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
  /**
   * The Sonic Rights tenant (`ten_<ULID>`) the event is for. Required for events Sonic Rights
   * consumes (sale.period_totals); it is how Sonic Rights knows whose catalog the totals belong to.
   */
  tenantRef?: string;
}

const DEFAULT_TIMEOUT_MS = 10_000;

export async function publishSeeEvent<K extends DirectFanzProducedEvent>(
  key: K,
  payload: SeeEventPayloads[K],
  options: PublishSeeEventOptions = {}
): Promise<PublishSeeEventResult> {
  const config = getSeeConfig();
  const secret = config.signingSecrets[0];
  const apiOrigin = config.origins.api;
  if (!config.enabled || !secret || !apiOrigin) return { sent: false, reason: 'disabled' };

  const [type, version] = key.split('@') as [string, string];
  const consumers = findEventContract(type, Number(version))?.consumers ?? [];
  if (consumers.includes('sonic-rights') && !options.tenantRef) {
    return { sent: false, reason: 'tenant_ref_required' };
  }

  const built = createSeeEvent(
    key,
    'directfanz',
    payload,
    options.now,
    options.tenantRef === undefined ? {} : { tenantRef: options.tenantRef }
  );
  if (!built.ok) return { sent: false, reason: `invalid: ${built.reasons.join(' ')}` };
  return sendStoredSeeEvent(JSON.stringify(built.value), options);
}

/** Re-sign the exact persisted bytes so ambiguous deliveries retry with the original event ID. */
export async function sendStoredSeeEvent(
  body: string,
  options: Pick<PublishSeeEventOptions, 'fetchImpl' | 'timeoutMs'> = {}
): Promise<PublishSeeEventResult> {
  const config = getSeeConfig();
  const secret = config.signingSecrets[0];
  const apiOrigin = config.origins.api;
  if (!config.enabled || !secret || !apiOrigin) return { sent: false, reason: 'disabled' };

  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { sent: false, reason: 'invalid_envelope' };
  }
  const checked = validateSeeEvent(raw);
  if (!checked.ok || checked.value.source_app !== 'directfanz') {
    return { sent: false, reason: 'invalid_envelope' };
  }
  const event = checked.value;
  if (event.type === 'sale.period_totals' && !event.tenant_ref) {
    return { sent: false, reason: 'tenant_ref_required' };
  }
  const signature = await signSeeBody(secret, body);
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const res = await doFetch(`${apiOrigin}${SEE_API_PATHS.eventsIngest()}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': 'directfanz-see-publisher/1',
        [SEE_SIGNATURE_HEADER]: signature,
      },
      body,
      signal: controller.signal,
      redirect: 'error',
    });
    if (!res.ok) {
      logger.warn('SEE event publish refused', {
        see_event_type: event.type,
        see_event_id: event.event_id,
        statusCode: res.status,
      });
      return { sent: false, reason: `http_${res.status}` };
    }
    if (event.type === 'sale.period_totals') {
      // Core confirms queue acceptance only. Reuse the frozen event after an ambiguous response.
      const receipt = await res.json().catch(() => null);
      const accepted = res.status === 202 && receipt?.received === true && !receipt.duplicate;
      // Core answers a duplicate with {event_id, duplicate:true}; tolerate received:true too.
      const duplicate = res.status === 200 && receipt?.duplicate === true;
      if (receipt?.event_id !== event.event_id || (!accepted && !duplicate)) {
        return { sent: false, reason: 'invalid_receipt' };
      }
    }
    return { sent: true, event_id: event.event_id };
  } catch (error) {
    const reason = controller.signal.aborted ? 'timeout' : 'network_error';
    logger.warn('SEE event publish failed', {
      see_event_type: event.type,
      see_event_id: event.event_id,
      reason,
    });
    return { sent: false, reason };
  } finally {
    clearTimeout(timer);
  }
}
