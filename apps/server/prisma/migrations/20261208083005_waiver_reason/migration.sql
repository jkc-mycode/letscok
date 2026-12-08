/*
  Warnings:

  - A unique constraint covering the columns `[memberId,reason,validFrom]` on the table `shuttle_waivers` will be added. If there are existing duplicate values, this will fail.

*/
-- CreateEnum
CREATE TYPE "ShuttleWaiverReason" AS ENUM ('ATTENDANCE', 'TOURNAMENT', 'BIRTHDAY', 'ETC');

-- DropIndex
DROP INDEX "shuttle_waivers_memberId_validFrom_key";

-- AlterTable
ALTER TABLE "shuttle_waivers" ADD COLUMN     "reason" "ShuttleWaiverReason" NOT NULL DEFAULT 'ATTENDANCE';

-- CreateIndex
CREATE UNIQUE INDEX "shuttle_waivers_memberId_reason_validFrom_key" ON "shuttle_waivers"("memberId", "reason", "validFrom");
