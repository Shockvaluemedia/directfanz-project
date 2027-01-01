# Scheduled jobs

Four routes do background work. A scheduler calls them over HTTPS with
`Authorization: Bearer <CRON_SECRET>`. All answer 404 until `CRON_SECRET` is
set, and 401 for a wrong secret. `GET` and `POST` both work.

| Route | Suggested cadence | What it does |
| --- | --- | --- |
| `/api/cron/marketing-events` | every 5 minutes | Retries marketing feed events whose first send failed (backoff up to 6 hours, 10 tries), then deletes delivered or failed events older than 30 days. Does nothing but the clean-up while the feed is off. |
| `/api/cron/party-reminders` | every 5 to 10 minutes | Emails ticket holders about one hour before a listening party. |
| `/api/cron/ticket-refunds` | every 15 minutes | Refunds paid tickets of canceled shows and parties. Canceling already does this, so a run only picks up refunds Stripe could not make then and payments that arrived after the cancellation. |
| `/api/cron/account-deletions` | every hour | Deletes accounts 30 days after their owner asked. The first run closes the account, and a run at least an hour later cancels its memberships on Stripe and erases it. **This cannot be undone.** |

## Safe to repeat or overlap

- Marketing events: each run claims a row with a conditional update before
  sending, so two overlapping runs never send the same event at once. The
  event id goes in the `X-DirectFanz-Event-Id` header so the receiver can drop
  a repeat.
- Party reminders: each ticket's reminder is claimed (`reminderSentAt`) before
  the email goes, and released if the send fails, so a ticket gets one
  reminder however often the route runs.
- Ticket refunds: each ticket's refund has a fixed Stripe idempotency key, and
  Stripe refuses a second full refund. The answer counts `failed`; look at the
  log when it stays above zero (a disputed payment can't be refunded).
- Account deletions: every step can be repeated, and a request is claimed with a
  conditional update, so an account can't be both kept and closed. A request
  that something holds up (tickets to refund, a company with no other owner)
  stays waiting. The answer counts `blocked` and `failed`; look at the log when
  either stays above zero.

A run that fails returns 500 and changes nothing that the next run can't pick
up, so a scheduler retry is harmless.
