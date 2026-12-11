# S.E.E. integration (DirectFanz side)

DirectFanz, Sonic Launchpad and Sonic Rights connect only through signed events and authorized
APIs. This is DirectFanz's first integration point. It is **off by default** and, while off,
nothing changes: the endpoint answers 404 and the publisher sends nothing.

## Shared contracts

`src/lib/see/contracts.ts` is a generated copy of `@see/contracts` (canonical source:
`Shockvaluemedia/sonic-rights` `packages/contracts/src/index.ts`; the first copy comes from
sonic-rights PR #3). Never edit it by hand. Regenerate from a sonic-rights checkout:

```bash
node ../sonic-rights/scripts/export-see-contracts.mjs src/lib/see/contracts.ts
```

`src/lib/see/__tests__/contracts-checksum.test.ts` recomputes the `sha256:` in the file header, so
a hand edit fails CI.

## Inbound: `POST /api/see/events`

`src/app/api/see/events/route.ts` (Node runtime). The shared SEE API delivers events here.

| Condition | Response |
| --- | --- |
| `SEE_INTEGRATION_ENABLED` not exactly `true` or `1` | `404 {"error":"Not found"}` (same as a parked API route) |
| Enabled, no signing secret of 32+ characters | `503` |
| Body over 64 KB (bytes actually read, not only `Content-Length`) | `413` |
| `see-signature` missing, malformed, stale (over 5 minutes) or wrong | `401` |
| Not JSON, or `validateSeeEvent` fails (shape, contract, producer, payload) | `422` with `reasons` |
| Valid event that DirectFanz does not consume | `422` with `reasons` |
| `event_id` already handled recently | `200 {"received":true,"duplicate":true}` |
| Otherwise | handler runs, `202 {"received":true,"event_id":...}` |

DirectFanz consumes only `release.published` v1 (from Sonic Launchpad) and `clearance.changed` v1
(from Sonic Rights).

Callers must send a `User-Agent` of at least 10 characters that does not contain `bot` or
`crawl`; the existing API middleware refuses anything else outside development. They should not
send an `Origin` header (server-to-server), or must send an allowed one, because of the CSRF origin
check. No middleware change was needed for this route.

### What is placeholder

- **Handlers** (`src/lib/see/handlers.ts`) only write one structured log line with the event type,
  version, `event_id` and the SEE IDs in the payload. Nothing is persisted: storing releases or
  clearance status needs `see_*` columns or tables, which need a Prisma migration that is out of
  scope for this step.
- **Dedupe** (`src/lib/see/dedupe.ts`) is an in-memory set per process (at most 10,000 IDs, 24
  hours). It is lost on restart and not shared between instances. Durable dedupe needs a
  `see_event_inbox` table keyed by `event_id` (a later migration).
- **Authentication** is the shared HMAC secret. Any holder of a secret can sign as any producer, so
  `source_app` is checked against the contract but not cryptographically bound to a sender.

## Outbound: `publishSeeEvent`

`src/lib/see/publisher.ts` sends the events DirectFanz produces, `sale.period_totals` v1 and
`artist.linked` v1. It returns `{ sent: false, reason: 'disabled' }` unless the flag is on, a valid
secret is set and `SEE_API_ORIGIN` is a valid https origin. Otherwise it builds the envelope with
`createSeeEvent(..., 'directfanz', ...)`, signs it with the first secret and POSTs it to
`${SEE_API_ORIGIN}/events/v1` with a 10 second timeout and no redirects. It never throws for
delivery problems; it returns `{ sent: false, reason }` (`http_<status>`, `timeout`,
`network_error` or `invalid: ...`). **No existing code path calls it yet.**

## Environment

All server-side; placeholders are in `.env.example`. Real values belong in the host's secret store.

| Variable | Purpose |
| --- | --- |
| `SEE_INTEGRATION_ENABLED` | `true` or `1` turns the integration on. Anything else, including unset, is off. |
| `SEE_EVENT_SIGNING_SECRETS` | Comma-separated HMAC secrets, each 32+ characters (shorter ones are ignored). The first signs outbound events; all verify inbound ones, for rotation. |
| `SEE_API_ORIGIN` | Shared SEE API origin (event ingest, registry). Needed to publish. |
| `SEE_RIGHTS_ORIGIN` | Sonic Rights origin. Not used yet. |
| `SEE_LAUNCHPAD_ORIGIN` | Sonic Launchpad origin. Not used yet. |
| `SEE_DIRECTFANZ_ORIGIN` | This app's public origin, as the other apps know it. Not used yet. |
| `SEE_IDENTITY_ORIGIN` | SEE ID sign-in origin. Not used yet. |

Origins must be `https://host` with no path (`http://localhost` is allowed for development); invalid
ones are ignored. No domain is hard-coded.

## Turning it on (later, needs approval)

1. Generate a secret, store it in the secret store for every app that shares it, and set
   `SEE_EVENT_SIGNING_SECRETS` and `SEE_API_ORIGIN`.
2. Set `SEE_INTEGRATION_ENABLED=true` in a non-production environment first.
3. Add persistence (migration) and durable dedupe before relying on received events.
