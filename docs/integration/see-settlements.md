# DirectFanz recording settlements

Run the following from the DirectFanz root with the existing server environment and a
database with all pilot migrations applied, including `20261213000001_see_early_refunds`. Only authorized operators should have
database access. Use synthetic purchases and test payments until the finance owner
approves real settlement inputs.

When a mapped drop becomes paid, its purchase, paid observation, artist credit and
inventory counter commit together. A refund creates an observation for the same original
UTC month. Stripe's refunded amount is cumulative. Only the highest observed refund
counts. A partial refund preserves the unit. A full refund removes it. Failed, expired
and unpaid orders contribute no revenue. A REVIEW payment holds the month until resolved.

## Refund delivery order

Payment and refund callbacks for a pilot purchase must identify its Stripe Connect
account. If a refund arrives first, `see_early_refunds` records the highest cumulative
amount for that account and payment intent. A purchase ID supplied in charge metadata
must agree with the order. A missing ID never authorizes a purchase. Checkout must
supply the same account and intent before the receipt can be matched.

An eligible checkout with a prior full refund goes straight to REFUNDED, releases the
reservation and records both payment and refund observations in one transaction.
There is no entitlement, sold unit or artist credit. A later full refund reverses the
original credit once. A partial refund reduces settlement principal and preserves
access. The existing artist dashboard credit stays provisional until a full reversal.
Do not infer a partial fee reversal or payout from that balance. Use verified processor
and fee evidence for settlement. Fully reversed fees produce zero net on a fully
refunded unit. Unreversed costs still appear in the report.

Before closing, reconcile any early receipts where `matchedAt` is null against the
connected account's balance report. Investigate missing checkout callbacks and
conflicting payment references. The migration cannot recover webhooks previously
acknowledged without recording the refund. Review historical payments separately.

## Payments held for review

An admin settles a REVIEW payment at `/admin/payments`, within two business days.

- **Check again and complete** reads the payment from Stripe and repeats every check a normal
  payment passes: full amount, no refund or dispute, buyer market, and Rights clearance. Any
  failure leaves the payment held. It cannot override a rights hold or reopen a sale. A completed
  sale belongs to the month of the original payment.
- **Refund in full** returns the money and the platform fee. The order changes to REFUNDED when
  Stripe's `charge.refunded` arrives, not before.

A payment for the wrong amount can only be refunded. Each action is written to the security log
with the admin's ID. There is no database record of who decided, since that needs a migration.

## Platform fee on refunds

Every `charge.refunded` for a one-time purchase returns the same share of the platform fee, to the
nearest cent, whether the refund was made here or in Stripe. The seller bears the card fee that
Stripe keeps. If Stripe refuses the fee refund, the webhook fails and Stripe retries it; the
buyer's access and the ledger are already settled by then. Membership refunds and bank disputes
are not covered.

## Reconcile before closing

Import a verified connected-account balance record from standard input. Supply one
object per invocation. Here is an illustrative synthetic record in USD cents.

```json
{
  "purchaseId": "synthetic-order-1",
  "paymentIntentId": "pi_synthetic_1",
  "evidenceId": "txn_synthetic_1",
  "currency": "USD",
  "amountMinor": 1200,
  "refundedMinor": 0,
  "retainedTaxMinor": 0,
  "processorFeeMinor": 80,
  "platformFeeMinor": 120,
  "platformReversedMinor": 0
}
```

- Match the charged amount, payment reference and platform fee to the original order.
  Use an actual balance transaction reference for evidenceId. For a refund, supply its
  own unique reference and the **new cumulative** refunded principal including refunded tax.
- Enter retained tax after refunds, the net processor fee after fee reversals, the
  original platform fee and the cumulative amount of platform fees reversed. The
  operator obtains these from settled balance reports. Reconcile the report against
  all payments and refunds before closing. This workflow does not fetch processor reports.
- An identical import is idempotent. Stop on conflicting evidence and investigate with
  Finance. A missing settlement on any latest observation holds close. The artist
  dashboard's estimated processing fee is excluded.

```sh
npx --no-install tsx scripts/see-settlements.ts record < verified-report.json
npx --no-install tsx scripts/see-settlements.ts close "$TENANT_REF" "$RECORDING_ID" 2026-11
npx --no-install tsx scripts/see-settlements.ts pending
npx --no-install tsx scripts/see-settlements.ts send "$EVENT_ID"
```

The close command returns an event ID for the immutable monthly snapshot. Use that
event ID for delivery. Only the aggregate recording totals go to the configured S.E.E.
gateway. Publishing requires the server-side S.E.E. flag, signing configuration and
API origin. The pending command lists unsent and held events. Schedule retries of
transient failures with backoff using the same event ID. A lost response can lead to
redelivery with the same body. A matching Core receipt confirms acceptance for delivery.
Missing, contradictory or mismatched receipts leave the event eligible for retry.
Check the downstream application outcome separately, including after a duplicate receipt.

## Corrections

Late refunds mark the original month for review and block further automated sends.
Import the new verified evidence for that cumulative refund, then compare the old
and proposed totals locally.

```sh
npx --no-install tsx scripts/see-settlements.ts review "$EVENT_ID"
```

Reconcile in-flight receipt status with the gateway. Finance must approve corrections
in Rights through its reviewed supersession workflow. The original snapshot remains
frozen, together with its local evidence manifest. The review command does not
transmit a replacement or release the hold.

The read-only preview uses a single database snapshot. It stops on outstanding
REVIEW purchases, missing settlement evidence or a mismatched frozen event. It
returns the tenant and event references, original and proposed aggregate totals,
and a `correction` object. That object is null if delivery has no confirmed receipt
or the replacement units and net amount match the frozen values.

1. In the indicated Rights tenant, inspect `GET /v1/payer-sales?see_asset_id=RECORDING_ID`.
   Match the original event ID in `event_ids` and verify source, dates, currency and
   amounts. Follow any `replaces_id` chain to the current active row. If receipt,
   attribution or prior corrections are unclear, stop and reconcile them first.
2. Check `GET /v1/payer-sales/review` and consult Finance about affected claims.
   Re-run the preview before approval. A matching active row needs no correction.
3. Once approved, an authorized Rights analyst may submit **only** the non-null
   `correction` object to `POST /v1/payer-sales/{id}/correct`, using the active
   Rights row ID. The object contains the full replacement units, net cents as a
   decimal string, and a reason referencing the original event. Keep the approval
   record and verify the new row. The DirectFanz command makes no HTTP calls.
