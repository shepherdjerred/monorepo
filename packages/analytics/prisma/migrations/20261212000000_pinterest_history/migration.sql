-- Source evidence remains separate from the live Pinterest projection.
CREATE TABLE "pinterest_history_snapshots" (
  "id" UUID NOT NULL PRIMARY KEY,
  "source" TEXT NOT NULL,
  "start_day" DATE NOT NULL,
  "end_day" DATE NOT NULL,
  "columns" JSONB NOT NULL,
  "column_types" JSONB NOT NULL,
  "row_count" INTEGER NOT NULL CHECK ("row_count" >= 0),
  "content_sha256" TEXT NOT NULL CHECK ("content_sha256" ~ '^[0-9a-f]{64}$'),
  "campaign_columns" JSONB NOT NULL,
  "campaign_column_types" JSONB NOT NULL,
  "campaign_count" INTEGER NOT NULL CHECK ("campaign_count" >= 0),
  "campaign_sha256" TEXT NOT NULL CHECK ("campaign_sha256" ~ '^[0-9a-f]{64}$'),
  "captured_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pinterest_history_window" CHECK ("start_day" < "end_day"),
  CONSTRAINT "pinterest_history_snapshot_identity" UNIQUE ("source", "start_day", "end_day", "content_sha256", "campaign_sha256")
);

CREATE TABLE "pinterest_history_campaigns" (
  "snapshot_id" UUID NOT NULL REFERENCES "pinterest_history_snapshots" ("id") ON DELETE RESTRICT,
  "campaign_id" TEXT NOT NULL,
  "values" JSONB NOT NULL,
  PRIMARY KEY ("snapshot_id", "campaign_id")
);

CREATE TABLE "pinterest_history_rows" (
  "snapshot_id" UUID NOT NULL REFERENCES "pinterest_history_snapshots" ("id") ON DELETE RESTRICT,
  "day" DATE NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "values" JSONB NOT NULL,
  PRIMARY KEY ("snapshot_id", "day", "campaign_id")
);
