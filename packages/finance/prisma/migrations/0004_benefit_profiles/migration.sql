SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE "benefit_profiles" (
    "account_id" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "decisions" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ (6) NOT NULL,

    CONSTRAINT "benefit_profiles_pkey" PRIMARY KEY ("account_id"),
    CONSTRAINT "benefit_profiles_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "accounts" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
