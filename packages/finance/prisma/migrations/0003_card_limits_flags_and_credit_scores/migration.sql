SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TYPE "CreditLimitSource" AS ENUM ('reported', 'manual');
CREATE TYPE "CreditBureau" AS ENUM ('equifax', 'experian', 'transunion');
CREATE TYPE "CreditScoreOrigin" AS ENUM ('manual', 'automatic');

-- Who said what the limit is, and the day it was true.
ALTER TABLE "accounts"
ADD COLUMN "credit_limit_source" "CreditLimitSource",
ADD COLUMN "credit_limit_as_of" DATE;

-- Set while a person says a transaction looks wrong.
ALTER TABLE "transactions" ADD COLUMN "flagged_at" TIMESTAMPTZ (6);

CREATE TABLE "credit_scores" (
    "id" TEXT NOT NULL,
    "bureau" "CreditBureau" NOT NULL,
    "model" TEXT NOT NULL,
    "score" BIGINT NOT NULL,
    "as_of_date" DATE NOT NULL,
    "source_name" TEXT,
    "origin" "CreditScoreOrigin" NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ (6) NOT NULL,

    CONSTRAINT "credit_scores_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "credit_scores_bureau_model_as_of_date_idx"
ON "credit_scores" ("bureau", "model", "as_of_date");
