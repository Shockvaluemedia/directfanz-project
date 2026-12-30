-- The artist's DirectFanz plan. Everyone starts on 'free'; 'plus' lowers the sales share
-- until planEndsAt. Only server code writes these.
ALTER TABLE "artists" ADD COLUMN "plan" TEXT NOT NULL DEFAULT 'free',
  ADD COLUMN "planEndsAt" TIMESTAMP(3),
  ADD CONSTRAINT "artists_plan_check" CHECK ("plan" IN ('free', 'plus'));
