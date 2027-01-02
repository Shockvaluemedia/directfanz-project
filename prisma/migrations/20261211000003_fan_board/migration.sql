-- Fan discussion boards (parked behind the "discussions" feature switch).
-- Additive only: two new tables, no change to existing ones.

-- CreateTable
CREATE TABLE "board_threads" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'VISIBLE',
    "replyCount" INTEGER NOT NULL DEFAULT 0,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "board_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "board_replies" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'VISIBLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "board_replies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "board_threads_artistId_status_pinned_lastActivityAt_idx" ON "board_threads"("artistId", "status", "pinned", "lastActivityAt");

-- CreateIndex
CREATE INDEX "board_threads_authorId_createdAt_idx" ON "board_threads"("authorId", "createdAt");

-- CreateIndex
CREATE INDEX "board_replies_threadId_createdAt_idx" ON "board_replies"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "board_replies_authorId_createdAt_idx" ON "board_replies"("authorId", "createdAt");

-- AddForeignKey
ALTER TABLE "board_threads" ADD CONSTRAINT "board_threads_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_threads" ADD CONSTRAINT "board_threads_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_replies" ADD CONSTRAINT "board_replies_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "board_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "board_replies" ADD CONSTRAINT "board_replies_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
