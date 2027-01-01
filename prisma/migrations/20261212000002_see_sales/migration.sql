CREATE TABLE "see_sales_ledger" (
    "purchaseId" TEXT NOT NULL,
    "refundedMinor" INTEGER NOT NULL,
    "tenantRef" TEXT NOT NULL,
    "recordingId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "paymentIntentId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "platformFeeMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "evidenceId" TEXT,
    "evidence" JSONB,
    CONSTRAINT "see_sales_ledger_pkey" PRIMARY KEY ("purchaseId", "refundedMinor"),
    CHECK ("refundedMinor" BETWEEN 0 AND "amountMinor"),
    CHECK ("platformFeeMinor" BETWEEN 0 AND "amountMinor"),
    CHECK (("evidenceId" IS NULL) = ("evidence" IS NULL))
);
CREATE UNIQUE INDEX "see_sales_ledger_evidenceId_key" ON "see_sales_ledger"("evidenceId");
CREATE INDEX "see_sales_ledger_tenantRef_recordingId_month_idx" ON "see_sales_ledger"("tenantRef", "recordingId", "month");

CREATE TABLE "see_sales_periods" (
    "eventId" TEXT NOT NULL,
    "tenantRef" TEXT NOT NULL,
    "recordingId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "evidenceIds" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "reviewAt" TIMESTAMP(3),
    CONSTRAINT "see_sales_periods_pkey" PRIMARY KEY ("eventId")
);
CREATE UNIQUE INDEX "see_sales_periods_tenantRef_recordingId_month_key" ON "see_sales_periods"("tenantRef", "recordingId", "month");
