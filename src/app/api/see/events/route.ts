import { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { getSeeConfig } from '@/lib/see/config';
import { SEE_SIGNATURE_HEADER, validateSeeEvent, verifySeeSignature } from '@/lib/see/contracts';
import {
  consumedEventKey,
  handleSeeEvent,
  SeeEventConflict,
  SeeEventRetryLater,
} from '@/lib/see/handlers';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Largest accepted event body, in bytes. */
const MAX_BODY_BYTES = 64 * 1024;

const json = (body: unknown, status: number) => NextResponse.json(body, { status });

/**
 * Reads the body as text, giving up as soon as it passes `max` bytes. Content-Length is only used
 * to refuse early; the bytes actually read are what count.
 */
async function readBodyLimited(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) return null;

  const stream = request.body;
  if (!stream || typeof stream.getReader !== 'function') {
    const text = await request.text();
    return Buffer.byteLength(text, 'utf8') > max ? null : text;
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * POST /api/see/events - inbox for signed S.E.E. events from the shared SEE API
 * (docs/integration/see-integration.md).
 *
 * Off (404, same body as a parked or missing API route) unless SEE_INTEGRATION_ENABLED is "true"
 * or "1". Accepts only release.published v1 and clearance.changed v1, signed with a secret from
 * SEE_EVENT_SIGNING_SECRETS. The response follows the inbox transaction.
 */
export async function POST(request: Request) {
  const config = getSeeConfig();
  if (!config.enabled) return json({ error: 'Not found' }, 404);

  if (config.signingSecrets.length === 0) {
    logger.warn('SEE event inbox is enabled but has no valid signing secret');
    return json({ error: 'Not configured' }, 503);
  }

  let rawBody: string | null;
  try {
    rawBody = await readBodyLimited(request, MAX_BODY_BYTES);
  } catch {
    return json({ error: 'Could not read body' }, 400);
  }
  if (rawBody === null) return json({ error: 'Payload too large' }, 413);

  const signatureOk = await verifySeeSignature(
    config.signingSecrets,
    rawBody,
    request.headers.get(SEE_SIGNATURE_HEADER)
  );
  if (!signatureOk) return json({ error: 'Unauthorized' }, 401);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return json({ error: 'Invalid event', reasons: ['Body must be JSON.'] }, 422);
  }

  const checked = validateSeeEvent(parsed);
  if (!checked.ok) return json({ error: 'Invalid event', reasons: checked.reasons }, 422);
  const event = checked.value;

  const key = consumedEventKey(event.type, event.version);
  if (!key) {
    return json(
      {
        error: 'Invalid event',
        reasons: [`DirectFanz does not consume ${event.type} v${event.version}.`],
      },
      422
    );
  }

  try {
    const outcome = await handleSeeEvent(key, event, rawBody);
    if (outcome === 'duplicate') {
      return json({ received: true, duplicate: true, event_id: event.event_id }, 200);
    }
    return json({ received: true, event_id: event.event_id }, 202);
  } catch (error) {
    if (error instanceof SeeEventConflict) return json({ error: error.message }, 409);
    if (error instanceof SeeEventRetryLater) {
      return NextResponse.json(
        { error: error.message },
        { status: 503, headers: { 'Retry-After': '300' } }
      );
    }
    logger.error('SEE event handler failed', {
      see_event_type: event.type,
      see_event_id: event.event_id,
    });
    return json({ error: 'Handler failed' }, 500);
  }
}
