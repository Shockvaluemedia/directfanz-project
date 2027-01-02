# S.E.E. integration (DirectFanz side)

DirectFanz, Sonic Launchpad and Sonic Rights connect only through signed events and authorized
APIs. The integration is **off by default**. When disabled, the inbox answers 404, the
publisher sends nothing and mapped releases cannot start new sales. Existing nonpilot drops
continue to use their usual checkout.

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
| Changed body for an existing event ID, mismatched mapping, or unsupported pilot release | `409` |
| Replay of a committed event with the same body | `200 {"received":true,"duplicate":true}` |
| Otherwise | handler runs, `202 {"received":true,"event_id":...}` |

DirectFanz consumes only `release.published` v1 (from Sonic Launchpad) and `clearance.changed` v1
(from Sonic Rights).

Callers must send a `User-Agent` of at least 10 characters that does not contain `bot` or
`crawl`; the existing API middleware refuses anything else outside development. They should not
send an `Origin` header (server-to-server), or must send an allowed one, because of the CSRF origin
check. No middleware change was needed for this route.

### Delivery and preparation

The server commits a receipt in `see_event_inbox` and its application in a single
transaction. Concurrent events with the same ID leave one receipt. The receipt stores
a SHA-256 hash, identifiers and decision fields. A rollback lets the sender retry.
Use a dedicated signing key for delivery from Core. Core must authenticate each producer
and its authorized tenant before routing an event.

1. Apply all Prisma migrations. An admin verifies the artist and links them at
   `/admin/rights` with their email, the Core artist ID and the Rights tenant reference. A
   pilot artist maps to exactly one tenant. Pause the link to prevent further activation and
   sales. A link with a release can't be removed. The admin's ID is in the security log.
2. A single-recording `release.published` creates one local `DRAFT` and stores the
   recording ID in `see_releases`. Missing mappings roll back the receipt. Retry after
   the operator approves the mapping. Subsequent events cannot replace a release.
3. The authenticated artist reads `GET /api/artist/drops` for the draft ID,
   `seeRecordingId` and next action. They upload one private audio file, then confirm the
   recording and price at `/dashboard/artist/drops`, which sends `PATCH /api/artist/drops/{id}`. For example,

   ```json
   { "status": "PUBLISHED", "price": 10, "seeRecordingId": "rec_01ARZ3NDEKTSV4RRFFQ69G5FAV", "contentIds": ["private-audio-id"] }
   ```

4. The pilot allows a fixed USD price and a US market. An admin checks proof of the
   buyer's country and records it at `/admin/rights` with its last valid day, a year away at most.
   The proof itself is not stored. No customer input or browser location can authorize the market.
   Missing, non-US or expired evidence blocks checkout. Stripe also collects a billing
   address. Fulfillment requires a US billing country and current market evidence.
5. On activation, checkout and fulfillment, read the release clearance from Core at
   `GET /rights/v1/clearances/{releaseId}?territory=US` with a tenant-scoped token.
   Only a current, effective `cleared` decision for the requested release qualifies.
   A clearance notification requests a refresh. A stale signal cannot reopen an offer.
   Unresolved or revoked decisions suspend published offers and flag pending orders.
   An artist may republish after clearance is restored.
6. A paid checkout with missing proof, changed clearance, mismatched totals or a late
   payment transitions to `REVIEW`. Operators inspect `purchases.reviewReason`, the
   original payment and the release decision before arranging a refund or escalation.
   Review grants no access and blocks the month's close. While Rights reports a sold
   release as not cleared, or its decision cannot be read, playback and downloads pause for
   everyone except the artist, and the drop page says so. Access returns with the founder's
   reinstatement. Purchases stay `PAID`, and a full refund still ends access. A signed media
   link issued before the hold works until it expires. DirectFanz normally asks Rights on
   every delivery check. After 30 checks for one release in ten seconds, a server process reuses
   the last answer for up to five seconds, so a hold can lag by that long during a flood. The first order locks its price and media association.
   The media trigger protects the stored asset reference. Use immutable storage objects
   so an upload cannot replace bytes at the original key.

## Who sells a release

The artist sells by default. An artist on the roster of an internal company (Streetlight's own,
`companies.internal`) can choose that company on `/dashboard/artist/drops`, or with
`PATCH /api/artist/drops/{id}` and `{ "sellerCompanyId": "streetlight" }`; `null` hands the sale
back. This works only for Sonic Rights releases and only while the release is off sale.

- Checkout, refunds, held payments and fee returns run on the seller's connected Stripe account.
  Each order keeps its seller and account, so a later change affects new orders only.
- The company needs `companies.stripeAccountId` and `isStripeOnboarded`; without them checkout is
  refused. No screen sets them, because Stripe is connected last and needs its own approval.
  After that, `account.updated` and `account.application.deauthorized` keep the flag current.
- New sales stop if the artist leaves the roster. They can take the release off sale and choose again.
- A company pays the standard platform fee. An artist's plan lowers only their own sales' fee.
- Company sales never change `artists.totalEarnings` or the money in the artist's reports. Staff see
  the company's totals on `/company`, before card fees, costs and any split. DirectFanz does not
  calculate the split, recouped costs or owner repayments; those terms are not settled.
- Monthly sales totals sent to Sonic Rights are the same whoever sells.
- Sales tax is not calculated or collected for either kind of seller.

## Outbound: `publishSeeEvent`

`src/lib/see/publisher.ts` sends the events DirectFanz produces, `sale.period_totals` v1 and
`artist.linked` v1. It returns `{ sent: false, reason: 'disabled' }` unless the flag is on, a valid
secret is set and `SEE_API_ORIGIN` is a valid https origin. Otherwise it builds the envelope with
`createSeeEvent(..., 'directfanz', ...)`, signs it with the first secret and POSTs it to
`${SEE_API_ORIGIN}/events/v1` with a 10 second timeout and no redirects. It never throws for
delivery problems; it returns `{ sent: false, reason }` (`http_<status>`, `timeout`,
`network_error` or `invalid: ...`). For pilot sales, the [settlement process](see-settlements.md)
signs each stored outbox payload again on retry while preserving its event ID.

## Environment

All server-side; placeholders are in `.env.example`. Real values belong in the host's secret store.

| Variable | Purpose |
| --- | --- |
| `SEE_INTEGRATION_ENABLED` | `true` or `1` turns the integration on. Anything else, including unset, is off. |
| `SEE_EVENT_SIGNING_SECRETS` | Comma-separated HMAC secrets, each 32+ characters (shorter ones are ignored). The first signs outbound events; all verify inbound ones, for rotation. |
| `SEE_API_ORIGIN` | Core origin for publishing events and fetching release clearance. |
| `SEE_RIGHTS_ACCESS_TOKEN` | Short-lived Core token bound to the service and tenant. Rotate before expiry. |
| `SEE_CHECKOUT_ENABLED` | Set to `true` or `1` for mapped offers only after preparation. Defaults off. |
| `SEE_RIGHTS_ORIGIN` | Sonic Rights origin. Not used yet. |
| `SEE_LAUNCHPAD_ORIGIN` | Sonic Launchpad origin. Not used yet. |
| `SEE_DIRECTFANZ_ORIGIN` | This app's public origin, as the other apps know it. Not used yet. |
| `SEE_IDENTITY_ORIGIN` | SEE ID sign-in origin. Not used yet. |

Origins must be `https://host` with no path (`http://localhost` is allowed for development); invalid
ones are ignored. No domain is hard-coded.

## Local verification

Use a disposable PostgreSQL database on loopback named `see_commerce_*` with its own
`DATABASE_URL`. The historical migration creates tables explicitly in `public`. Use
a separate database for isolation. Run the following with Node 20.

```sh
npm run db:generate
npx --no-install prisma migrate deploy
NODE_ENV=test npx --no-install tsx scripts/verify-see-commerce.ts
NODE_ENV=test node --import tsx scripts/verify-see-reservations.ts
```

The test stubs Core and Stripe in memory. It verifies concurrent inbox delivery, artist
approval, private media, market and clearance gates, pending review, paid entitlement,
refunds and replay. It leaves synthetic rows in the disposable database for inspection.
Production credentials and production activation are outside this test.

The reservation check also runs from the paired Sonic Rights pilot. It exercises UTC,
Chicago and Kathmandu database sessions, daylight-saving transitions, inclusive opening,
exclusive expiry, six buyers competing for capped and uncapped inventory, and repeated
callbacks. Require a zero exit and the final `PASS SEE reservation verification complete`
line. A checkout that loses its version must refresh the offer. A late non-pilot
payment without free capacity enters review without access or credit. Mapped releases
retain the existing late-payment review rule even if capacity is available.
