-- Lets Streetlight be the seller of its own artists' Sonic Rights releases.
-- Additive only: new columns that are empty or false on every existing row, which
-- keeps today's meaning (the artist sells).

-- AlterTable
ALTER TABLE "companies" ADD COLUMN "stripeAccountId" TEXT,
ADD COLUMN "isStripeOnboarded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "drops" ADD COLUMN "sellerCompanyId" TEXT;

-- AlterTable
ALTER TABLE "purchases" ADD COLUMN "sellerCompanyId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "companies_stripeAccountId_key" ON "companies"("stripeAccountId");

-- CreateIndex
CREATE INDEX "purchases_sellerCompanyId_status_idx" ON "purchases"("sellerCompanyId", "status");

-- AddForeignKey
ALTER TABLE "drops" ADD CONSTRAINT "drops_sellerCompanyId_fkey" FOREIGN KEY ("sellerCompanyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_sellerCompanyId_fkey" FOREIGN KEY ("sellerCompanyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
