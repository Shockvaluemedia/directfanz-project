-- AlterTable
ALTER TABLE "purchases" ADD COLUMN     "reviewReason" TEXT,
ADD COLUMN     "seeReleaseId" TEXT;

-- AlterTable
ALTER TABLE "drops" ADD COLUMN     "seeReleaseId" TEXT;

-- CreateTable
CREATE TABLE "see_artists" (
    "artistId" TEXT NOT NULL,
    "tenantRef" TEXT NOT NULL,
    "localArtistId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "see_artists_pkey" PRIMARY KEY ("artistId")
);

-- CreateTable
CREATE TABLE "see_releases" (
    "releaseId" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "tenantRef" TEXT NOT NULL,
    "recordingId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,

    CONSTRAINT "see_releases_pkey" PRIMARY KEY ("releaseId")
);

-- CreateTable
CREATE TABLE "see_event_inbox" (
    "eventId" TEXT NOT NULL,
    "sourceApp" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "bodyHash" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "territory" TEXT,
    "status" TEXT,
    "effectiveDate" TEXT,

    CONSTRAINT "see_event_inbox_pkey" PRIMARY KEY ("eventId")
);

-- CreateIndex
CREATE UNIQUE INDEX "see_artists_artistId_tenantRef_key" ON "see_artists"("artistId", "tenantRef");

-- CreateIndex
CREATE UNIQUE INDEX "see_artists_tenantRef_localArtistId_key" ON "see_artists"("tenantRef", "localArtistId");

-- CreateIndex
CREATE INDEX "see_releases_tenantRef_recordingId_idx" ON "see_releases"("tenantRef", "recordingId");

-- CreateIndex
CREATE INDEX "see_event_inbox_assetId_territory_occurredAt_idx" ON "see_event_inbox"("assetId", "territory", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "drops_seeReleaseId_key" ON "drops"("seeReleaseId");

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_seeReleaseId_fkey" FOREIGN KEY ("seeReleaseId") REFERENCES "see_releases"("releaseId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "see_artists" ADD CONSTRAINT "see_artists_localArtistId_fkey" FOREIGN KEY ("localArtistId") REFERENCES "artists"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "see_releases" ADD CONSTRAINT "see_releases_artistId_tenantRef_fkey" FOREIGN KEY ("artistId", "tenantRef") REFERENCES "see_artists"("artistId", "tenantRef") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drops" ADD CONSTRAINT "drops_seeReleaseId_fkey" FOREIGN KEY ("seeReleaseId") REFERENCES "see_releases"("releaseId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "see_markets" (
    "fanId" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "see_markets_pkey" PRIMARY KEY ("fanId"),
    CONSTRAINT "see_markets_fanId_fkey" FOREIGN KEY ("fanId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Prevent deletion or replacement of media sold (or being sold) through a pilot order, including
-- through an independent content endpoint. Moderation can still change status.
CREATE FUNCTION see_protect_order_media() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND
      (OLD."artistId", OLD."type", OLD."fileUrl", OLD."visibility") IS NOT DISTINCT FROM
      (NEW."artistId", NEW."type", NEW."fileUrl", NEW."visibility") THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "drop_content" dc JOIN "drops" d ON d.id = dc."dropId"
    JOIN "purchases" p ON p."seeReleaseId" = d."seeReleaseId"
    WHERE dc."contentId" = OLD.id
      -- Failed and expired checkouts never charged anyone and hold nothing.
      AND p."status" NOT IN ('FAILED', 'EXPIRED')
  ) THEN
    RAISE EXCEPTION 'Media is locked by a release order' USING ERRCODE = '23503';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER see_order_media_lock BEFORE DELETE OR UPDATE OF "artistId", "type", "fileUrl", "visibility"
ON "content" FOR EACH ROW EXECUTE FUNCTION see_protect_order_media();
