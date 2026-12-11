/*
  Warnings:

  - A unique constraint covering the columns `[memberId,reason,validFrom,couponNo]` on the table `shuttle_waivers` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterEnum
ALTER TYPE "ShuttleWaiverKind" ADD VALUE 'WAIT';

-- DropIndex
DROP INDEX "shuttle_waivers_memberId_reason_validFrom_key";

-- AlterTable
ALTER TABLE "shuttle_waivers" ADD COLUMN     "couponNo" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE INDEX "shuttle_waivers_couponNo_idx" ON "shuttle_waivers"("couponNo");

-- CreateIndex
CREATE UNIQUE INDEX "shuttle_waivers_memberId_reason_validFrom_couponNo_key" ON "shuttle_waivers"("memberId", "reason", "validFrom", "couponNo");
