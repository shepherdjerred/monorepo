import { Counter, Gauge, Histogram } from "prom-client";
import { registry } from "#src/metrics/registry.ts";

/**
 * Participant-crawl metrics. Labels are closed vocabularies only: never a
 * PUUID, match id, route-of-player or other unbounded value.
 */

/** Matches the crawl stored, by whether a reduced timeline was sampled. */
export const crawlMatchesCrawledTotal = new Counter({
  name: "scout_crawl_matches_crawled_total",
  help: "Matches the participant crawl stored in raw segments",
  labelNames: ["timeline"] as const,
  registers: [registry],
});

/** Frontier rows by crawl depth (0 = seeded from a tracked match). */
export const crawlFrontierSize = new Gauge({
  name: "scout_crawl_frontier_size",
  help: "Players in the participant-crawl frontier by depth",
  labelNames: ["depth"] as const,
  registers: [registry],
});

/**
 * Crawl requests the budget refused, by reason: a Riot ledger reason
 * (`retry-after`, `probe-in-flight`, `app-window`, `method-window`) or
 * `daily-match-budget` when the day's match budget is spent. In `observe`
 * mode a ledger refusal is recorded though the request is still sent.
 */
export const crawlBudgetRefusalsTotal = new Counter({
  name: "scout_crawl_budget_refusals_total",
  help: "Participant-crawl budget refusals by reason",
  labelNames: ["reason"] as const,
  registers: [registry],
});

/** Riot 429 responses received by a crawl-class request. */
export const crawlRiot429Total = new Counter({
  name: "scout_crawl_riot_429_total",
  help: "Riot 429 responses received by the participant crawl",
  labelNames: ["limit_type"] as const,
  registers: [registry],
});

/** The crawl utilisation target in force, after clamping; set every tick. */
export const crawlUtilisationTargetRatio = new Gauge({
  name: "scout_crawl_utilisation_target_ratio",
  help: "Participant-crawl Riot utilisation target in force (clamped)",
  registers: [registry],
});

/** Matches the latest tick was allowed: remaining daily budget over remaining ticks. */
export const crawlTickMatchAllowance = new Gauge({
  name: "scout_crawl_tick_match_allowance",
  help: "Matches the latest participant-crawl tick was allowed by daily pacing",
  registers: [registry],
});

/** Crawl ticks by how they ended. */
export const crawlTicksTotal = new Counter({
  name: "scout_crawl_ticks_total",
  help: "Participant-crawl ticks by outcome",
  labelNames: ["status"] as const,
  registers: [registry],
});

export const crawlTickStopsTotal = new Counter({
  name: "scout_crawl_tick_stops_total",
  help: "Participant-crawl ticks by the reason they stopped",
  labelNames: ["reason"] as const,
  registers: [registry],
});

export const crawlTickDuration = new Histogram({
  name: "scout_crawl_tick_duration_seconds",
  help: "Duration of a participant-crawl tick",
  labelNames: ["reason"] as const,
  buckets: [0.01, 1, 5, 15, 30, 60, 120, 240, 300],
  registers: [registry],
});

export const crawlAdmissionWait = new Histogram({
  name: "scout_crawl_admission_wait_seconds",
  help: "Requested wait when Scout defers a crawl call, including retries",
  labelNames: ["decision"] as const,
  buckets: [0.01, 0.1, 1, 5, 10, 15, 30, 60, 300, 600],
  registers: [registry],
});

export const crawlMatchesToday = new Gauge({
  name: "scout_crawl_matches_today",
  help: "Durable matches stored since the start of the tick's UTC day",
  registers: [registry],
});

export const crawlDailyBudget = new Gauge({
  name: "scout_crawl_daily_match_budget",
  help: "Configured maximum stored crawl matches per UTC day",
  registers: [registry],
});

export const crawlCommittedRawBytes = new Gauge({
  name: "scout_crawl_committed_raw_bytes",
  help: "Compressed bytes of crawl segments in the durable segment ledger",
  registers: [registry],
});

export const crawlEligibleFrontier = new Gauge({
  name: "scout_crawl_frontier_eligible",
  help: "Frontier rows whose next eligible time has passed, by depth",
  labelNames: ["depth"] as const,
  registers: [registry],
});

export const crawlOldestEligibleAge = new Gauge({
  name: "scout_crawl_frontier_oldest_eligible_age_seconds",
  help: "Age of the oldest eligible frontier row, or zero when empty",
  labelNames: ["depth"] as const,
  registers: [registry],
});
