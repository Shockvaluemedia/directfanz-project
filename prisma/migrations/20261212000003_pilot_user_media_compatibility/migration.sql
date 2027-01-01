-- Bring a database created via migrate deploy in line with the user and
-- private-media fields Prisma reads for the pilot. Preserve existing data.
BEGIN;
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "privacySettings" JSONB,
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'ACTIVE';

-- 20250923_add_ai_features used unquoted identifiers, so PostgreSQL folded
-- these three column names to lowercase. Keep existing review history and
-- indexes. A database previously created from schema.prisma already has them.
DO $$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['reviewReason', 'reviewedAt', 'reviewedBy'] LOOP
    IF EXISTS (SELECT 1 FROM pg_attribute
               WHERE attrelid = '"content"'::regclass AND attname = lower(name) AND NOT attisdropped)
      AND NOT EXISTS (SELECT 1 FROM pg_attribute
                      WHERE attrelid = '"content"'::regclass AND attname = name AND NOT attisdropped)
    THEN
      EXECUTE format('ALTER TABLE "content" RENAME COLUMN %I TO %I', lower(name), name);
    END IF;
  END LOOP;
END;
$$;

ALTER TABLE "content"
  ADD COLUMN IF NOT EXISTS "reviewReason" TEXT,
  ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT;
COMMIT;
