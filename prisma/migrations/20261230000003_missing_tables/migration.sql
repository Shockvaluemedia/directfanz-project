-- Four tables the app already uses but no migration ever created: follows,
-- data and account requests, consent records and age checks. Then three log
-- tables whose columns were created in lower case get the names the app uses.
-- Nothing is dropped and no existing row changes.

-- CreateTable
CREATE TABLE "follows" (
    "id" TEXT NOT NULL,
    "followerId" TEXT NOT NULL,
    "followedId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gdpr_requests" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "requestDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completionDate" TIMESTAMP(3),
    "reason" TEXT,
    "email" TEXT NOT NULL,
    "verificationToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gdpr_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_records" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "consentType" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "source" TEXT NOT NULL,
    "version" TEXT NOT NULL,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "age_verifications" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "dateOfBirth" TIMESTAMP(3) NOT NULL,
    "verificationMethod" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isMinor" BOOLEAN NOT NULL,
    "parentalConsentRequired" BOOLEAN NOT NULL,
    "parentalConsentGiven" BOOLEAN,

    CONSTRAINT "age_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "follows_followerId_idx" ON "follows"("followerId");

-- CreateIndex
CREATE INDEX "follows_followedId_idx" ON "follows"("followedId");

-- CreateIndex
CREATE UNIQUE INDEX "follows_followerId_followedId_key" ON "follows"("followerId", "followedId");

-- CreateIndex
CREATE INDEX "gdpr_requests_userId_status_idx" ON "gdpr_requests"("userId", "status");

-- CreateIndex
CREATE INDEX "gdpr_requests_status_requestDate_idx" ON "gdpr_requests"("status", "requestDate");

-- CreateIndex
CREATE INDEX "consent_records_userId_consentType_idx" ON "consent_records"("userId", "consentType");

-- CreateIndex
CREATE UNIQUE INDEX "age_verifications_userId_key" ON "age_verifications"("userId");

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_followerId_fkey" FOREIGN KEY ("followerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follows" ADD CONSTRAINT "follows_followedId_fkey" FOREIGN KEY ("followedId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gdpr_requests" ADD CONSTRAINT "gdpr_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "age_verifications" ADD CONSTRAINT "age_verifications_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rename columns (data stays in place)
ALTER TABLE "ai_agent_logs" RENAME COLUMN "agentid" TO "agentId";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "agenttype" TO "agentType";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "createdat" TO "createdAt";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "errormessage" TO "errorMessage";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "processingtimems" TO "processingTimeMs";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "taskdata" TO "taskData";
ALTER TABLE "ai_agent_logs" RENAME COLUMN "tasktype" TO "taskType";
ALTER TABLE "moderation_logs" RENAME COLUMN "contentid" TO "contentId";
ALTER TABLE "moderation_logs" RENAME COLUMN "createdat" TO "createdAt";
ALTER TABLE "moderation_logs" RENAME COLUMN "userid" TO "userId";
ALTER TABLE "price_optimizations" RENAME COLUMN "artistid" TO "artistId";
ALTER TABLE "price_optimizations" RENAME COLUMN "createdat" TO "createdAt";
ALTER TABLE "price_optimizations" RENAME COLUMN "isactive" TO "isActive";
ALTER TABLE "price_optimizations" RENAME COLUMN "optimizedamount" TO "optimizedAmount";
ALTER TABLE "price_optimizations" RENAME COLUMN "originalamount" TO "originalAmount";
ALTER TABLE "price_optimizations" RENAME COLUMN "originalpriceid" TO "originalPriceId";
ALTER TABLE "price_optimizations" RENAME COLUMN "testenddate" TO "testEndDate";
ALTER TABLE "price_optimizations" RENAME COLUMN "testpriceid" TO "testPriceId";
ALTER TABLE "price_optimizations" RENAME COLUMN "teststartdate" TO "testStartDate";
ALTER TABLE "price_optimizations" RENAME COLUMN "updatedat" TO "updatedAt";
