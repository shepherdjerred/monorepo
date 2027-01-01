import { Counter, Gauge } from "prom-client";
import { registry } from "#src/metrics/registry.ts";

export const reportLakeCompactionRowsTotal = new Counter({
  name: "report_lake_compaction_rows_total",
  help: "Total lake rows written by compaction, by table and tier (fold/rebuild).",
  labelNames: ["table", "tier"] as const,
  registers: [registry],
});

/**
 * Rows skipped because a stored rawJson blob failed Zod validation. This is
 * the early-warning signal that the Raw* schemas drifted from stored data —
 * alert when it grows.
 */
export const reportLakeCompactionSkippedTotal = new Counter({
  name: "report_lake_compaction_skipped_total",
  help: "Stored rows skipped during lake compaction due to rawJson parse failures.",
  labelNames: ["table"] as const,
  registers: [registry],
});

/**
 * Matches derived into `lane_results` whose 15:00 checkpoint frame omits a
 * participant, so they carry no lane result (`checkpoint_complete = false`).
 * Riot boundary data; growth means timelines with partial frames are arriving.
 */
export const reportLakeLaneCheckpointIncompleteTotal = new Counter({
  name: "report_lake_lane_checkpoint_incomplete_total",
  help: "Matches derived into lane_results with an incomplete 15:00 checkpoint frame, by tier.",
  labelNames: ["tier"] as const,
  registers: [registry],
});

export const reportLakeStagingWritesTotal = new Counter({
  name: "report_lake_staging_writes_total",
  help: "Ingest-time staging file writes by table and status.",
  labelNames: ["table", "status"] as const,
  registers: [registry],
});

export const reportLakeLastPublishTimestamp = new Gauge({
  name: "report_lake_last_publish_timestamp_seconds",
  help: "Unix time of the most recently published lake build, by tier.",
  labelNames: ["tier"] as const,
  registers: [registry],
});

/** Read from disk at scrape time, so a restart never reports a stale value. */
export const reportLakePublished = new Gauge({
  name: "report_lake_published",
  help: "Whether the report lake has a readable published build (1) or not (0).",
  registers: [registry],
});

/**
 * Retained crawl days by whether the published build holds every committed
 * segment of the day, set by each rebuild and catch-up pass. A labelled gauge
 * has no series until then, so a restart never reports a false zero.
 */
export const reportLakeCrawlDays = new Gauge({
  name: "report_lake_crawl_days",
  help: "Retained participant-crawl days in the published lake build after the last rebuild, by status (complete/missing).",
  labelNames: ["status"] as const,
  registers: [registry],
});

/**
 * The store of games people saved for themselves. Every series starts with
 * the first job that reports it, so a stage where the jobs don't run yet has
 * none and raises no alert.
 */
export const personalStoreLastSuccess = new Gauge({
  name: "scout_personal_store_last_success_timestamp_seconds",
  help: "Unix time each personal store job last finished, by kind (fold/rebuild/sweep/check).",
  labelNames: ["kind"] as const,
  registers: [registry],
});

export const personalStoreFailuresTotal = new Counter({
  name: "scout_personal_store_failures_total",
  help: "Personal store jobs that stopped with an error, by kind.",
  labelNames: ["kind"] as const,
  registers: [registry],
});

export const personalStoreUnreadableGames = new Gauge({
  name: "scout_personal_store_unreadable_games",
  help: "Saved games the last build left out because their file is missing or broken, by kind (fold/rebuild).",
  labelNames: ["kind"] as const,
  registers: [registry],
});

export const personalStoreProblems = new Gauge({
  name: "scout_personal_store_problems",
  help: "What the daily check found that should never exist, by problem.",
  labelNames: ["problem"] as const,
  registers: [registry],
});
