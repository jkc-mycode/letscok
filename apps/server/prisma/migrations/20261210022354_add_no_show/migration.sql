-- CreateTable
CREATE TABLE "no_shows" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "no_shows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "no_shows_memberId_idx" ON "no_shows"("memberId");

-- CreateIndex
CREATE UNIQUE INDEX "no_shows_sessionId_memberId_key" ON "no_shows"("sessionId", "memberId");

-- AddForeignKey
ALTER TABLE "no_shows" ADD CONSTRAINT "no_shows_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "no_shows" ADD CONSTRAINT "no_shows_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;
