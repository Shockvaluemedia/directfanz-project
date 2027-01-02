-- Lets a canceled membership run to the end of the month the fan paid for.
-- Additive only: empty on every existing row, which keeps today's meaning (it renews).

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN "cancelAt" TIMESTAMP(3);
