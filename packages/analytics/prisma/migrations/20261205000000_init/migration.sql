-- Analytics initial schema: sites, person identity resolution, range-partitioned events,
-- daily rollups, Pinterest Ads warehouse tables, resolved views, and read-only SQL role.

CREATE TABLE "sites" (
    "site_key" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "write_token" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "sites_pkey" PRIMARY KEY ("site_key")
);

CREATE TABLE "persons" (
    "id" UUID NOT NULL,
    "properties" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "persons_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "person_distinct_ids" (
    "distinct_id" TEXT NOT NULL,
    "person_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "person_distinct_ids_pkey" PRIMARY KEY ("distinct_id"),
    CONSTRAINT "person_distinct_ids_person_id_fkey"
        FOREIGN KEY ("person_id") REFERENCES "persons"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "person_distinct_ids_person_id_idx" ON "person_distinct_ids" ("person_id");

CREATE TABLE "events" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "insert_id" TEXT,
    "site_key" TEXT NOT NULL,
    "stage" TEXT NOT NULL DEFAULT 'prod',
    "source" TEXT NOT NULL DEFAULT 'web',
    "event" TEXT NOT NULL,
    "distinct_id" TEXT NOT NULL,
    "session_id" TEXT,
    "host" TEXT,
    "pathname" TEXT,
    "referrer_domain" TEXT,
    "utm_source" TEXT,
    "utm_medium" TEXT,
    "utm_campaign" TEXT,
    "utm_content" TEXT,
    "guild_id" TEXT,
    "country_code" TEXT,
    "city" TEXT,
    "browser" TEXT,
    "os" TEXT,
    "device_type" TEXT,
    "lcp_ms" DOUBLE PRECISION,
    "inp_ms" DOUBLE PRECISION,
    "cls" DOUBLE PRECISION,
    "fcp_ms" DOUBLE PRECISION,
    "dwell_ms" INTEGER,
    "max_scroll_pct" INTEGER,
    "properties" JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT "events_pkey" PRIMARY KEY ("id", "occurred_at")
) PARTITION BY RANGE ("occurred_at");

CREATE TABLE "events_default" PARTITION OF "events" DEFAULT;

CREATE UNIQUE INDEX "events_dedupe_idx"
    ON "events" ("occurred_at", "site_key", "insert_id")
    WHERE "insert_id" IS NOT NULL;

CREATE INDEX "events_site_occurred_idx" ON "events" ("site_key", "occurred_at" DESC);
CREATE INDEX "events_event_occurred_idx" ON "events" ("event", "occurred_at" DESC);
CREATE INDEX "events_distinct_occurred_idx" ON "events" ("distinct_id", "occurred_at" DESC);
CREATE INDEX "events_session_occurred_idx" ON "events" ("session_id", "occurred_at" DESC) WHERE "session_id" IS NOT NULL;
CREATE INDEX "events_host_occurred_idx" ON "events" ("host", "occurred_at" DESC) WHERE "host" IS NOT NULL;
CREATE INDEX "events_guild_occurred_idx" ON "events" ("guild_id", "occurred_at" DESC) WHERE "guild_id" IS NOT NULL;
CREATE INDEX "events_utm_campaign_idx" ON "events" ("utm_campaign", "occurred_at" DESC) WHERE "utm_campaign" IS NOT NULL;
CREATE INDEX "events_properties_gin_idx" ON "events" USING GIN ("properties" jsonb_path_ops);

CREATE TABLE "daily_site_rollups" (
    "day" DATE NOT NULL,
    "site_key" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "pageviews" INTEGER NOT NULL DEFAULT 0,
    "unique_visitors" INTEGER NOT NULL DEFAULT 0,
    "sessions" INTEGER NOT NULL DEFAULT 0,
    "rageclicks" INTEGER NOT NULL DEFAULT 0,
    "dead_clicks" INTEGER NOT NULL DEFAULT 0,
    "exceptions" INTEGER NOT NULL DEFAULT 0,
    "p75_lcp_ms" DOUBLE PRECISION,
    "p75_inp_ms" DOUBLE PRECISION,
    "p75_cls" DOUBLE PRECISION,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "daily_site_rollups_pkey" PRIMARY KEY ("day", "site_key", "host")
);

CREATE TABLE "pinterest_entities" (
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "objective_type" TEXT,
    "utm_campaign" TEXT,
    "utm_content" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pinterest_entities_pkey" PRIMARY KEY ("entity_type", "entity_id")
);

CREATE TABLE "pinterest_daily_metrics" (
    "day" DATE NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "outbound_clicks" INTEGER NOT NULL DEFAULT 0,
    "spend_micros" BIGINT NOT NULL DEFAULT 0,
    "conversions" INTEGER NOT NULL DEFAULT 0,
    "ctr" DOUBLE PRECISION,
    "cpc_micros" BIGINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pinterest_daily_metrics_pkey" PRIMARY KEY ("day", "entity_type", "entity_id")
);

CREATE OR REPLACE FUNCTION ensure_event_partitions(months_ahead INT)
RETURNS INTEGER
LANGUAGE plpgsql
AS $$
DECLARE
    base_month TIMESTAMPTZ := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    offset_idx INT;
    part_start TIMESTAMPTZ;
    part_end TIMESTAMPTZ;
    part_name TEXT;
    created_count INT := 0;
    existed BOOLEAN;
BEGIN
    IF months_ahead < 0 THEN
        months_ahead := 0;
    END IF;
    FOR offset_idx IN -1..months_ahead LOOP
        part_start := base_month + make_interval(months => offset_idx);
        part_end := base_month + make_interval(months => offset_idx + 1);
        part_name := format('events_%s', to_char(part_start AT TIME ZONE 'UTC', 'YYYY_MM'));
        SELECT to_regclass(format('%I', part_name)) IS NOT NULL INTO existed;
        IF NOT existed THEN
            EXECUTE format(
                'CREATE TABLE IF NOT EXISTS %I PARTITION OF events FOR VALUES FROM (%L) TO (%L)',
                part_name,
                part_start,
                part_end
            );
            created_count := created_count + 1;
        END IF;
    END LOOP;
    RETURN created_count;
END;
$$;

SELECT ensure_event_partitions(4);

CREATE OR REPLACE VIEW "resolved_events" AS
SELECT
    e."id",
    e."occurred_at",
    e."received_at",
    e."insert_id",
    e."site_key",
    e."stage",
    e."source",
    e."event",
    e."distinct_id",
    COALESCE(pdi."person_id"::TEXT, e."distinct_id") AS "person_id",
    COALESCE(p."properties", '{}'::jsonb) AS "person_properties",
    e."session_id",
    e."host",
    e."pathname",
    e."referrer_domain",
    e."utm_source",
    e."utm_medium",
    e."utm_campaign",
    e."utm_content",
    e."guild_id",
    e."country_code",
    e."city",
    e."browser",
    e."os",
    e."device_type",
    e."lcp_ms",
    e."inp_ms",
    e."cls",
    e."fcp_ms",
    e."dwell_ms",
    e."max_scroll_pct",
    e."properties"
FROM "events" e
LEFT JOIN "person_distinct_ids" pdi ON pdi."distinct_id" = e."distinct_id"
LEFT JOIN "persons" p ON p."id" = pdi."person_id";

CREATE OR REPLACE VIEW "public_sites" AS
SELECT
    "site_key",
    "hostname",
    "aliases",
    "enabled",
    "created_at",
    "updated_at"
FROM "sites";

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'analytics_ro') THEN
        CREATE ROLE analytics_ro NOLOGIN;
    END IF;
    EXECUTE format('GRANT analytics_ro TO %I', current_user);
END $$;

REVOKE ALL ON TABLE "sites", "events", "person_distinct_ids" FROM analytics_ro;
GRANT USAGE ON SCHEMA public TO analytics_ro;
GRANT SELECT ON TABLE
    "resolved_events",
    "persons",
    "public_sites",
    "daily_site_rollups",
    "pinterest_entities",
    "pinterest_daily_metrics"
TO analytics_ro;
