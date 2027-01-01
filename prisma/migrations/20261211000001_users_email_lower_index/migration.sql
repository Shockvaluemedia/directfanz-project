-- Sign-in falls back to a literal case-insensitive email match
-- (src/lib/find-user-by-login-email.ts: lower(email) = lower($1)) for older
-- accounts stored in mixed case. Index the expression so that lookup, and
-- every sign-in attempt for an unknown address, stays an index scan.
-- Non-unique on purpose: existing rows may already differ only in case.
CREATE INDEX IF NOT EXISTS "users_email_lower_idx" ON "public"."users" (lower("email"));
