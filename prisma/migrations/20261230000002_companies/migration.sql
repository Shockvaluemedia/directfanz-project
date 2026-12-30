-- Company accounts: a label or manager, its staff and its artist roster.
-- Additive only: two new tables, no change to existing ones.

-- CreateTable
CREATE TABLE "companies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "internal" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_people" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "userId" TEXT,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "codeHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "invitedBy" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_people_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "company_people_codeHash_key" ON "company_people"("codeHash");

-- CreateIndex
CREATE INDEX "company_people_companyId_status_idx" ON "company_people"("companyId", "status");

-- CreateIndex
CREATE INDEX "company_people_userId_status_idx" ON "company_people"("userId", "status");

-- AddForeignKey
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_people" ADD CONSTRAINT "company_people_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Streetlight is the first company. An admin invites its owner from /admin/companies.
INSERT INTO "companies" ("id", "name", "internal", "updatedAt")
VALUES ('streetlight', 'Streetlight Eternal Entertainment', true, CURRENT_TIMESTAMP);
