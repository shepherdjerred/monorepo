BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE "findings"
ADD COLUMN "evidence_key" TEXT,
ADD COLUMN "decisions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN "reassessment_requested" BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
