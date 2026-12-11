# DirectFanz — Production Readiness

**As of 2026-12-11.** Branch checked: `integration-testing` at `8b51747`
(merge of #61). This file takes precedence over every other status doc
(see `AGENTS.md`). Older docs that say "95% ready", "LIVE", or name Vercel as
the platform (`NEXT_STEPS.md`, `PRODUCTION_STATUS_REPORT.md`) are out of date.

## Verdict

**Not launch-ready.** Nothing is deployed from this repo: no hosting target
has been chosen or provisioned, and the Vercel workflow skips because its
secrets are not set. Code-side, most of the July blockers are fixed. What is
left: sign-in brute-force protection (#55), high `npm audit` advisories, and
owner actions (secret rotation, hosting, production config).

## Launch blockers

| Item | Status | Evidence | Owner |
| --- | --- | --- | --- |
| Leaked secrets (`NEXTAUTH_SECRET`, `JWT_SECRET`, `ENCRYPTION_KEY`, DB password) rotated; sessions invalidated; resets forced for accounts in the old committed `*.db` files | **Unverified.** Nothing in the repo shows it happened | Values remain in git history | Owner |
| Sign-in rate limit and account lockout | **Open.** The `/api/auth/*` limiter in `src/middleware.ts` still uses test values (100/min, burst and adaptive off). `AuthSecurityManager` in `src/lib/auth-security.ts` is not called from the sign-in path | [#55](https://github.com/Shockvaluemedia/directfanz-project/pull/55) (draft, being finished) | Engineering |
| High `npm audit` advisories (11 high, 0 critical) | **Open.** The Security Scanning "Dependency Audit" job fails on `integration-testing` | `.github/workflows/security.yml`; fix PR in preparation | Engineering |
| Hosting target chosen and provisioned | **Open.** Undecided; nothing provisioned | [#56](https://github.com/Shockvaluemedia/directfanz-project/pull/56) (draft) | Owner |
| Production database migrated (Prisma migrations through `20261124000001_release_costs`) | **Open.** No production database is confirmed | `prisma/migrations/`; [#58](https://github.com/Shockvaluemedia/directfanz-project/pull/58) (draft) | Owner + Engineering |
| Production services configured (Stripe live keys and webhook, SendGrid sender, Redis, private S3 bucket, IVS key pair) | **Unverified** | `.env.example`, `docs/stripe-webhooks.md`, `docs/aws-s3-setup.md` | Owner |
| Simulated subscriptions off in production | **Done in code.** Always off when `NODE_ENV=production`, whatever `ALLOW_SIMULATED_SUBSCRIPTIONS` says; a `true` value only logs a `[SECURITY]` error | `src/lib/subscription-mode.ts` | Engineering |

## Done and verified in code

Checked by reading code on `integration-testing`. None of this has been
exercised in a production environment.

- **Password reset is real.** It uses hashed, single-use, expiring tokens,
  sends email, rate-limits by IP and by email, and gives the same reply for
  known and unknown addresses. Merged in #49. See
  `src/app/api/auth/forgot-password/route.ts`,
  `src/app/api/auth/reset-password/route.ts`, and `src/lib/password-reset.ts`.
- **Stripe webhooks are idempotent.** Events are claimed by `event.id` in the
  `stripe_webhook_events` table. Duplicates are skipped and events already in
  progress return 409. See `src/lib/stripe-webhook-idempotency.ts` and
  `src/app/api/payments/webhooks/route.ts`. Stripe Connect events are bound to
  their account.
- **Simulated subscriptions are always off in production**, even if
  `ALLOW_SIMULATED_SUBSCRIPTIONS=true` is set (`src/lib/subscription-mode.ts`).
- **Storage uses a private S3 bucket with short-lived signed links** (#59,
  `src/lib/storage/`). Gated media goes through a proxy (#52). A dry-run-first
  Blob→S3 copy script is in `scripts/migrate-blob-to-s3.ts`. `@vercel/blob` is
  no longer a runtime dependency. `next.config.js` still whitelists the Blob
  image host.
- **Payments portal:** the connected account comes from the member's own
  membership on the server (`src/app/api/payments/portal/route.ts`).
- **Content access checks `currentPeriodEnd`** (`src/lib/content-access.ts`).
- **Server-side page gate** for `/dashboard`, `/profile`, `/messages`,
  `/studio`, `/upload`, and `/settings` (session-cookie check in
  `src/middleware.ts`).
- **Next.js 15.5.x and patched next-auth** (#50, #53, #48). The critical audit
  gate in CI passes.
- **Product additions merged in November:** purchases, drops, presale,
  memberships, 10% platform fee, fan list, marketing feed, listening parties on
  Amazon IVS, video releases, and release cost report (#54, #57, #60, #61, #62).
  This adds a dependency on AWS (S3, IVS), whichever host is chosen.
- **July trust-sprint fixes are still in place:** test/debug routes removed,
  admin role checks, upload path-traversal fix, no fallback JWT secret, and the
  content search paywall bypass closed.

## Remaining risks (not blockers, should be fixed)

- `/admin` pages are not in the middleware page gate. The admin API routes do
  check roles.
- Upload validation in `src/lib/storage/validation.ts` does not check the file
  signature (magic bytes), and there is no AV scan.
- The CSP still allows `'unsafe-inline'` and `'unsafe-eval'`
  (`src/lib/security-headers.ts`).
- There are still two auth configs: `src/lib/auth.ts` and
  `src/lib/auth-production.ts` (the latter is still imported by
  `src/app/api/data-export/route.ts`).
- Email verification is not enforced at sign-in.
- `.env.example` points to `infra/aws`, which exists only in draft #56.

## Open PRs relevant to launch

| PR | What | State |
| --- | --- | --- |
| [#55](https://github.com/Shockvaluemedia/directfanz-project/pull/55) | Redis-backed sign-in rate limit and account lockout | Draft; being finished. **Blocker** |
| [#56](https://github.com/Shockvaluemedia/directfanz-project/pull/56) | AWS Terraform, Dockerfile, manual deploy workflow | Draft. Nothing applied; merging it provisions nothing |
| [#58](https://github.com/Shockvaluemedia/directfanz-project/pull/58) | Database copy scripts, AWS runbook, key checklist | Draft |
| [#45](https://github.com/Shockvaluemedia/directfanz-project/pull/45) | Password recovery (older attempt) | Merge conflicts. Looks superseded by merged #49; close or rebase |
| [#46](https://github.com/Shockvaluemedia/directfanz-project/pull/46) | Protect local env files (`.gitignore`) | Open, mergeable |
| [#47](https://github.com/Shockvaluemedia/directfanz-project/pull/47) | Remove inert backup artifacts | Open, mergeable |
| Dependabot #2–#32 | Mostly majors from Dec 2025–Feb 2026 (zod 4, stripe 20, tailwind 4, eslint 9, node 25 image, …) | Stale. Each needs its own validation; do not bulk-merge |

## CI state (on `8b51747`)

| Check | Result |
| --- | --- |
| CI: typecheck, lint, test, critical audit, build (`.github/workflows/ci-cd.yml`) | Pass |
| Security: SAST (Semgrep) | Pass |
| Security: Dependency Audit (`npm audit --audit-level=high`) | **Fail.** 11 high: `minimatch`, `postcss`, `rollup`, `sharp` (libvips), `zod`, and others. Fix PR in preparation |
| Security: Dependency Review | Skipped on push. **Fails on PRs** because the repo's dependency graph setting is off |
| Deploy to Vercel (`.github/workflows/vercel-deploy.yml`) | "Success", but every deploy step is skipped because the Vercel secrets are not configured |

## Owner actions

1. **Confirm the leaked secrets were rotated and existing sessions
   invalidated.** This includes the database password, and forced resets for
   accounts in the old `*.db` files. Until confirmed, treat them as
   compromised. Purging them from git history is a separate, optional
   approved task.
2. **Leave `ALLOW_SIMULATED_SUBSCRIPTIONS` out** of the production
   environment. The code ignores it there, but a `[SECURITY]` log line means
   someone set it.
3. **Choose hosting.** The recommendation is AWS ECS Fargate in a dedicated
   AWS account, since storage and IVS already need AWS. This is **undecided,
   and nothing is provisioned.** Until it is decided, the Vercel and AWS files
   in the repo are history.
4. **Turn on the dependency graph** (repo Settings → Security / Code security)
   so Dependency Review can run on PRs.
5. After hosting is chosen: set Stripe live keys and the webhook
   (`/api/payments/webhooks`), the SendGrid sender, Redis, the S3 bucket, the
   IVS key pair, and the domain and `NEXTAUTH_URL`. Keep the values in the
   host's secret store.
