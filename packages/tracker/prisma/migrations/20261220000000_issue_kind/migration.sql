-- CreateEnum
CREATE TYPE "IssueKind" AS ENUM ('bug', 'feature', 'improvement', 'ops', 'research');

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN "kind" "IssueKind";
