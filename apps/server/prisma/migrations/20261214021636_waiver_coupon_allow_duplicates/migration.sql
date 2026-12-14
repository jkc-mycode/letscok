-- DropIndex
DROP INDEX "shuttle_waivers_couponNo_idx";

-- DropIndex
DROP INDEX "shuttle_waivers_memberId_reason_validFrom_couponNo_key";

-- CreateIndex
CREATE INDEX "shuttle_waivers_memberId_reason_validFrom_idx" ON "shuttle_waivers"("memberId", "reason", "validFrom");
