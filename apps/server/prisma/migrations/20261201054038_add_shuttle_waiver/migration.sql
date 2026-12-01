-- CreateEnum
CREATE TYPE "ShuttleWaiverKind" AS ENUM ('FULL', 'ONE');

-- CreateTable
CREATE TABLE "shuttle_waivers" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "kind" "ShuttleWaiverKind" NOT NULL,
    "validFrom" DATE NOT NULL,
    "validUntil" DATE NOT NULL,
    "usedAttendanceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shuttle_waivers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shuttle_waivers_usedAttendanceId_key" ON "shuttle_waivers"("usedAttendanceId");

-- CreateIndex
CREATE INDEX "shuttle_waivers_validFrom_validUntil_idx" ON "shuttle_waivers"("validFrom", "validUntil");

-- CreateIndex
CREATE UNIQUE INDEX "shuttle_waivers_memberId_validFrom_key" ON "shuttle_waivers"("memberId", "validFrom");

-- AddForeignKey
ALTER TABLE "shuttle_waivers" ADD CONSTRAINT "shuttle_waivers_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shuttle_waivers" ADD CONSTRAINT "shuttle_waivers_usedAttendanceId_fkey" FOREIGN KEY ("usedAttendanceId") REFERENCES "attendances"("id") ON DELETE SET NULL ON UPDATE CASCADE;
