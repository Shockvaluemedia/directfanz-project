# DirectFanz on AWS (Terraform)

Infrastructure as code for running DirectFanz in its own AWS account,
directfanz-prod (776498672997, us-east-1). **Nothing in this folder has been
applied and production is not approved.** Every step below that creates,
changes or pays for something in AWS, DNS or GitHub needs the owner's yes
first, with a fresh price.

The site starts closed: until `public_access = true`, the load balancer
answers 403 to everyone except the addresses in `allowed_cidrs`. Payments stay
off while the Stripe keys in the app secret are empty strings, and the links to
Sonic Launchpad and Sonic Rights stay off until `see_integration_enabled`.

## What it builds

| Piece | File | Setting |
| --- | --- | --- |
| Network | `network.tf` | Own VPC, 2 zones. Public subnets for the load balancer and the task (public IP, no NAT gateway). Private subnets for Postgres and Valkey. Free S3 gateway endpoint. |
| App | `app.tf` | ECR image, ECS Fargate ARM64, 0.5 vCPU / 1 GB, 1 task, rolling deploys with automatic rollback. Logs 30 days. |
| Load balancer | `app.tf` | Idle timeout 300 s for chat, health check `/api/health`, sticky sessions. HTTP only in phase 1; HTTPS (TLS 1.3 policy) and redirects in phase 2. Closed to the public until `public_access = true`. |
| Secrets | `app.tf` | Secrets Manager `directfanz-prod/app` (JSON, values set by hand) plus the RDS-managed database login. Injected when the task starts. |
| Database | `data.tf` | RDS Postgres 16, db.t4g.micro, 20 GB gp3 growing to 100 GB, encrypted, TLS forced, private, 7-day backups, deletion protection, final snapshot. |
| Cache | `data.tf` | ElastiCache Valkey 8, cache.t4g.micro, encrypted at rest and in transit (`rediss://`). |
| Files | `storage.tf` | Private S3 bucket, all public access blocked, TLS only, encrypted, versioned (old versions gone after 30 days), CORS for signed browser uploads. |
| Listening parties | `app.tf` | Task role may create and manage only IVS channels tagged `Project=directfanz`. Playback key pair is made by hand (below). |
| Domain | `dns.tf` | Uses the existing public Route 53 zone for directfanz.io in the management account (958972795537). Writes ACM validation records, CAA, and (at cutover) apex/www aliases to the load balancer. Does not create a zone or change name servers. www redirects to the apex. |
| Scheduled calls and IVS events | `schedules.tf` | EventBridge POSTs `/api/cron/marketing-events` every 5 min, `/api/cron/party-reminders` every 10 min, `/api/cron/ticket-refunds` every 15 min and `/api/cron/account-deletions` every hour, and forwards IVS "Stream Start"/"Stream End" events to `/api/webhooks/ivs` (so OBS-only parties go live and end by themselves), all with `Authorization: Bearer <CRON_SECRET>`. Off until switched on. |
| Database tunnel | `db-access.tf` + `scripts/db-tunnel.sh` | No standing access. A one-off ARM task (no secrets, SSM-only role, own security group) that the script starts with ECS Exec, port-forwards to RDS through, and stops on exit. It also stops itself after the time given (4 hours at most). |
| Alerts | `monitoring.tf` | $100 monthly budget (80% actual, 100% forecast) and alarms for no healthy task, memory over 85%, 5xx bursts and low database storage, by email. |
| Deploys | `deploy-role.tf` + `.github/workflows/deploy-aws.yml` | GitHub OIDC role usable only from this repo's `production` environment on `main`. Manual workflow only. |

## Environment variables the app receives

Plain settings (set by Terraform): `NODE_ENV`, `PORT`, `HOSTNAME`,
`NEXTAUTH_URL`, `NEXT_PUBLIC_APP_URL`, `ALLOWED_ORIGINS`, `AWS_REGION`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `REDIS_URL`,
`AWS_S3_BUCKET_NAME` (and the same value as `S3_BUCKET_NAME`),
`USE_LOCAL_STORAGE=false`, `PLATFORM_FEE_PERCENT` (10, from
`platform_fee_percent`), `SEE_INTEGRATION_ENABLED`, `SEE_CHECKOUT_ENABLED`
(both `false`), `SEE_API_ORIGIN` and `IVS_PLAYBACK_KEY_PAIR_ARN` (once set), plus
anything in `app_environment` (for example `FROM_EMAIL` or `COMMUNITY_SLUG`).

From the app secret (JSON keys, `app_secret_keys`): `NEXTAUTH_SECRET`,
`JWT_SECRET`, `ENCRYPTION_KEY`, `TOKEN_ENCRYPTION_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`,
`STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `SENDGRID_API_KEY`,
`CRON_SECRET`, `MARKETING_WEBHOOK_SECRET`, `SMS_INBOUND_TOKEN`,
`IVS_PLAYBACK_PRIVATE_KEY`, and with `see_integration_enabled` also
`SEE_EVENT_SIGNING_SECRETS` and `SEE_RIGHTS_ACCESS_TOKEN`. Every key listed must exist in the secret (an
empty string is fine for features that are off) or ECS won't start the task.

The secret must also hold `DB_APP_PASSWORD`, a fresh password for the site's own
database login, `directfanz_app`. It can read and change rows but not tables. The
migration task creates it and is the only task that gets the owner login, whose
password RDS rotates every week. To change `DB_APP_PASSWORD`, save the new value
and deploy with migrations on. The container's entrypoint
(`docker/entrypoint.sh`) turns the login into `DATABASE_URL` with `sslmode=require`.

Browser-visible values (`NEXT_PUBLIC_*`) are baked in at image build time and
come from GitHub environment variables in the deploy workflow. The browser
finds the chat server through `NEXT_PUBLIC_WEBSOCKET_URL`; left unset it uses
the site's own address, which is right here because one task serves both.

## DNS role in the management account (create by hand)

directfanz.io is registered at Hostinger. Its DNS is the existing public
hosted zone in the Organization management account, 958972795537. That zone
holds only NS and SOA today. Keep it. Do not create a second zone, and do
not change the name servers.

Terraform in directfanz-prod assumes a role in 958972795537 and writes only
the records this site needs: ACM DNS validation, CAA, and later the apex and
www aliases. Create that role before the first `terraform plan`.

1. In 958972795537, open the existing `directfanz.io` hosted zone and copy
   its zone ID (starts with `Z`). Put that value in `dns_hosted_zone_id`.
2. Create IAM role `directfanz-prod-dns` with the trust policy in
   `dns-role-trust.json`. Replace `TERRAFORM_OPERATOR_ARN` with the IAM user
   or role in 776498672997 that will run Terraform. The ExternalId is
   `directfanz-prod-dns` unless you change `dns_role_external_id`.
3. Attach the permissions policy in `dns-role-policy.json`. Replace
   `HOSTED_ZONE_ID` with the zone ID from step 1. The role can read that one
   zone and change records in it. It cannot create or delete zones, and it
   cannot touch any other zone. `route53:GetChange` is required so Terraform
   can wait for a record change to finish; change IDs are not zone-scoped.
4. In 776498672997, the identity that runs Terraform needs
   `sts:AssumeRole` on `arn:aws:iam::958972795537:role/directfanz-prod-dns`.
5. Leave Hostinger pointing at the existing zone's name servers.

The default provider still refuses any account other than 776498672997. The
`aws.dns` provider refuses any account other than 958972795537.

## Order of steps (each needs a yes)

1. **State bucket.** In 776498672997, create the S3 bucket named in
   `backend.hcl.example` (`directfanz-terraform-state-776498672997`) with
   versioning, default encryption, and Block Public Access on. Then
   `cp backend.hcl.example backend.hcl` and
   `terraform init -backend-config=backend.hcl`. Use an administrator sign-in
   for the directfanz-prod account; Terraform refuses any other account.
2. **DNS role and zone ID.** Create the role in 958972795537 as described
   above, and note the existing hosted zone ID.
3. **Variables.** `cp terraform.tfvars.example terraform.tfvars`, set
   `alert_email` and `dns_hosted_zone_id`, and put the testers' addresses in
   `allowed_cidrs`. Leave `existing_site_records` empty: the zone has no apex
   or www records today.
4. **Phase 1 apply.** `terraform plan`, review, then `terraform apply`. This
   creates everything in 776498672997 (the bill starts here) with the site on
   the load balancer's own HTTP address. It also writes the certificate
   validation records and CAA into the existing zone. It changes nothing at
   the registrar.
5. **Secrets.** Generate fresh values on your own computer, leave the Stripe
   keys as empty strings, and save the whole JSON straight into the
   `directfanz-prod/app` secret, for example with
   `aws secretsmanager put-secret-value --secret-id directfanz-prod/app --secret-string file://app-secret.json`,
   then delete the local file. Never reuse the leaked values. Include
   `DB_APP_PASSWORD`. Every key in `app_secret_keys` must be present; an empty
   string is fine for a feature that is off.
6. **IVS playback key.** Make a P-384 key pair locally, import the public
   half with `aws ivs import-playback-key-pair`, put the private half in the
   app secret as `IVS_PLAYBACK_PRIVATE_KEY`, and set
   `ivs_playback_key_pair_arn`.
7. **GitHub.** Create the `production` environment with required reviewers,
   and set its variable `AWS_DEPLOY_ROLE_ARN` to the `github_deploy_role_arn`
   output. Optional variables: `NEXT_PUBLIC_APP_URL`,
   `NEXT_PUBLIC_SENTRY_DSN`.
8. **First deploy.** Run "Deploy to AWS (manual)" from `main`. It builds the
   image, starts it once against a throwaway database, pushes it, runs the migrations, and rolls the service. Check that the public pages
   load on the `load_balancer_url` output. Sign-in only works over HTTPS (its
   cookies are refused on plain HTTP), so test accounts after step 9.
9. **Phase 2 apply.** Set `enable_https = true` and apply. Terraform waits for
   the certificate, then serves HTTPS. Run the deploy again so the app gets its
   new address (see below). Name servers stay unchanged.
10. **Cutover.** Set `site_on_aws = true` and apply. The apex and www records
    are written as aliases to the load balancer. Leave `existing_site_records`
    as it is: setting `site_on_aws` back to false removes those aliases when
    the map is empty, or restores the saved records when it is not.
11. **Scheduled calls and IVS events.** Set `enable_schedules = true` and apply, then copy the
    cron secret into the EventBridge connection once (the value never enters
    Terraform):
    ```bash
    aws events update-connection --name directfanz-prod-cron \
      --authorization-type API_KEY \
      --auth-parameters "{\"ApiKeyAuthParameters\":{\"ApiKeyName\":\"Authorization\",\"ApiKeyValue\":\"Bearer $(aws secretsmanager get-secret-value --secret-id directfanz-prod/app --query SecretString --output text | jq -r .CRON_SECRET)\"}}"
    ```
12. **Opening.** Only after the security test is closed and a restore has
    worked: set `public_access = true` and apply.
13. **Budget tag.** In Billing, activate the `Project` cost allocation tag so
    the budget counts DirectFanz resources.

## Changing the app's settings

Terraform writes settings and secret names to a template. An apply alone doesn't
change the running app: run "Deploy to AWS (manual)" afterwards, for the same
commit if nothing else changed. That covers `enable_https`,
`see_integration_enabled`, `ivs_playback_key_pair_arn` and `app_environment`.

## Reaching the database

RDS has no public address, and the app service has no shell access. To check a
practice restore or make the first admin, open a tunnel from your own machine
(needs the AWS CLI v2, the Session Manager plugin, terraform and jq):

```bash
infra/aws/scripts/db-tunnel.sh 120     # minutes; Ctrl-C closes it early
```

While it runs, Postgres answers on `127.0.0.1:5432` (set `LOCAL_PORT` to use
another). Connect to host `127.0.0.1`, database
`directfanz`, with `sslmode=require` and the login from the RDS-managed secret
(`db_secret_arn` output), read into your own shell only. Closing the script
stops the task; nothing keeps listening. Each run costs a few cents.

## Checks you can run without AWS access

```bash
cd infra/aws
terraform fmt -check -recursive
terraform init -backend=false -lockfile=readonly
terraform validate
terraform test   # mocked AWS provider; plans every phase offline
cd ../..
docker build -t directfanz:check .
infra/aws/scripts/check-image.sh directfanz:check   # migrations, then the site, all local
```

`.github/workflows/infra-check.yml` runs the same checks on pull requests. It
has no AWS credentials.

## Known limits

- Nothing has run against real AWS: permissions, the cross-account DNS role,
  the certificate wait, the tunnel and Valkey over TLS are first proven by
  the phase 1 apply.
- One task only. A second copy needs a socket.io Redis adapter first.
- While the site is closed, Stripe and the other apps can't reach it either.
  Before test payments or the app links are turned on, either open the site or
  add their exact paths to the load balancer rules in `app.tf`.
