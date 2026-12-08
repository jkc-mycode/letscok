-- DropIndex
DROP INDEX "shuttle_waivers_usedAttendanceId_key";

-- CreateIndex
CREATE INDEX "shuttle_waivers_usedAttendanceId_idx" ON "shuttle_waivers"("usedAttendanceId");
