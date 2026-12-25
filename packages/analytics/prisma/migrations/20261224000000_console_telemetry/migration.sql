-- Route views and slow API calls from the operator consoles. Kept apart from
-- "events": the public endpoint cannot write here, console use does not count
-- as site traffic, and "client_id" has no link to "persons".

CREATE TABLE "console_telemetry" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "console" TEXT NOT NULL,
    "client_id" UUID NOT NULL,
    "event" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "duration_ms" INTEGER NOT NULL,
    "duration_capped" BOOLEAN NOT NULL,
    "view" TEXT,
    "procedure" TEXT,
    "batch_size" INTEGER,
    "optional" BOOLEAN,
    "browser" TEXT,
    "device_type" TEXT,
    CONSTRAINT "console_telemetry_pkey" PRIMARY KEY ("id")
);

-- Serves both the dashboard's time window and the daily delete.
CREATE INDEX "console_telemetry_occurred_at_idx" ON "console_telemetry"("occurred_at");

GRANT SELECT ON TABLE "console_telemetry" TO analytics_ro;
