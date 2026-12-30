CREATE TABLE "scout_legacy_history" (
    "case_number" INTEGER NOT NULL,
    "muted" BOOLEAN NOT NULL,
    "metadata" JSONB NOT NULL,
    CONSTRAINT "scout_legacy_history_pkey" PRIMARY KEY ("case_number"),
    CONSTRAINT "scout_legacy_history_case_number_fkey"
    FOREIGN KEY ("case_number") REFERENCES "support_cases" ("number")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "scout_legacy_imports" (
    "environment" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ (6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "scout_legacy_imports_pkey" PRIMARY KEY ("environment")
);
